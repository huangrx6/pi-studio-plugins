import { useCallback, useEffect, useRef, useState } from 'react';
import { createUniver, defaultTheme, greenTheme, LocaleType, mergeLocales } from '@univerjs/presets';
import { UniverSheetsCorePreset } from '@univerjs/preset-sheets-core';
import UniverPresetSheetsCoreZhCN from '@univerjs/preset-sheets-core/locales/zh-CN';
import '@univerjs/preset-sheets-core/lib/index.css';
import { AlertTriangle } from 'lucide-react';
import { message, type AttachmentData } from '../bridge';
import type { PaperTone } from '../viewState';
import { dataUrlToUint8Array, saveAttachmentBytes, saveAttachmentText, type EditorWorkspaceProps } from './doc-utils';

function buildUniverTheme(paper: PaperTone, isDark: boolean) {
  if (isDark) {
    return {
      ...defaultTheme,
      gray: { ...defaultTheme.gray, 0: '#181a1f', 50: '#1f2229', 100: '#272b34' },
    };
  }
  if (paper === 'warm') {
    return {
      ...defaultTheme,
      gray: { ...defaultTheme.gray, 0: '#faf5e6', 50: '#f4efe0', 100: '#ebe4d2' },
    };
  }
  if (paper === 'green') {
    return {
      ...greenTheme,
      gray: { ...greenTheme.gray, 0: '#ecf5ec', 50: '#e2efe2', 100: '#d7e8d7' },
    };
  }
  return defaultTheme;
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') inQuotes = false;
      else cell += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function serializeCsvRows(rows: string[][]): string {
  return rows.map(row => row.map(cell => {
    if (/[",\r\n]/.test(cell)) return `"${cell.replaceAll('"', '""')}"`;
    return cell;
  }).join(',')).join('\n') + '\n';
}

function parseCellRef(ref: string): { row: number; col: number } | null {
  const m = /^([A-Z]+)(\d+)$/i.exec(ref.trim());
  if (!m) return null;
  let col = 0;
  for (const ch of m[1].toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { row: Number(m[2]) - 1, col: col - 1 };
}

function argbToHex(argb?: string): string | undefined {
  if (!argb || typeof argb !== 'string') return undefined;
  const clean = argb.replace(/^#/, '');
  if (clean.length === 8) return '#' + clean.slice(2);
  if (clean.length === 6) return '#' + clean;
  return undefined;
}

function hexToArgb(hex?: string): string | undefined {
  if (!hex || typeof hex !== 'string') return undefined;
  const clean = hex.replace(/^#/, '');
  if (clean.length === 6) return 'FF' + clean.toUpperCase();
  if (clean.length === 8) return clean.toUpperCase();
  return undefined;
}

function borderStyleToUniver(style?: string): number {
  switch (style) {
    case 'thin': return 1;
    case 'hair': return 2;
    case 'dotted': return 3;
    case 'dashed': return 4;
    case 'medium': return 8;
    case 'double': return 6;
    case 'thick': return 13;
    default: return 1;
  }
}

function extractExcelCell(value: unknown, formulaOverride?: string): { v?: string | number | boolean; f?: string; t?: number } {
  if (value === null || value === undefined) {
    return formulaOverride ? { f: formulaOverride.startsWith('=') ? formulaOverride : `=${formulaOverride}` } : {};
  }
  if (typeof value === 'number') return { v: value, t: 2 };
  if (typeof value === 'boolean') return { v: value ? 1 : 0, t: 3 };
  if (typeof value === 'string') return { v: value, t: 1 };
  if (value instanceof Date) {
    const iso = value.toISOString();
    return { v: iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso.slice(0, 19).replace('T', ' '), t: 1 };
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (Array.isArray(obj.richText)) {
      return { v: obj.richText.map((p: { text?: string }) => p?.text || '').join(''), t: 1 };
    }
    const rawFormula = typeof obj.formula === 'string' && obj.formula ? obj.formula : formulaOverride;
    if (rawFormula || typeof obj.sharedFormula === 'string') {
      const f = rawFormula ? (rawFormula.startsWith('=') ? rawFormula : `=${rawFormula}`) : undefined;
      const res = obj.result !== undefined && obj.result !== null ? extractExcelCell(obj.result) : {};
      return f ? { ...res, f } : res;
    }
    if (typeof obj.error === 'string') return { v: obj.error, t: 1 };
    if (obj.result !== undefined && obj.result !== null) return extractExcelCell(obj.result);
    if (obj.text !== undefined && obj.text !== null) return extractExcelCell(obj.text);
    if (typeof obj.hyperlink === 'string') return { v: obj.hyperlink, t: 1 };
    return {};
  }
  return { v: String(value), t: 1 };
}

async function attachmentToWorkbookData(attachment: AttachmentData): Promise<Record<string, any>> {
  if (attachment.ext === '.csv' && typeof attachment.text === 'string') {
    const rawRows = parseCsvRows(attachment.text);
    const cellData: Record<number, Record<number, any>> = {};
    let maxCol = 0;
    rawRows.forEach((row, r) => {
      cellData[r] = {};
      maxCol = Math.max(maxCol, row.length);
      row.forEach((raw, c) => {
        if (raw === '') return;
        const asNum = Number(raw);
        const isNum = raw.trim() !== '' && !Number.isNaN(asNum) && !/^0\d/.test(raw.trim());
        cellData[r][c] = {
          v: isNum ? asNum : raw,
          t: isNum ? 2 : 1,
          ...(r === 0 ? { s: { bl: 1 } } : {}),
        };
      });
    });
    const sheetId = 'sheet-csv';
    return {
      id: `wb-${attachment.path}`,
      name: attachment.name,
      appVersion: '3.0.0-alpha',
      locale: LocaleType.ZH_CN,
      styles: {},
      sheetOrder: [sheetId],
      sheets: {
        [sheetId]: {
          id: sheetId,
          name: attachment.name.replace(/\.csv$/i, '') || 'Sheet1',
          rowCount: Math.max(100, rawRows.length + 30),
          columnCount: Math.max(26, maxCol + 6),
          cellData,
          freeze: rawRows.length > 1 ? { xSplit: 0, ySplit: 1, startRow: 1, startColumn: 0 } : undefined,
        },
      },
    };
  }

  const ExcelMod = await import('exceljs');
  const ExcelJS = ExcelMod.default ?? ExcelMod;
  const wb = new ExcelJS.Workbook();
  const bytes = dataUrlToUint8Array(attachment.dataUrl || '');
  await wb.xlsx.load(bytes.buffer as ArrayBuffer);

  const sheets: Record<string, any> = {};
  const sheetOrder: string[] = [];

  wb.worksheets.forEach((ws, index) => {
    const id = `sheet-${index + 1}`;
    sheetOrder.push(id);
    const cellData: Record<number, Record<number, any>> = {};
    const columnData: Record<number, any> = {};
    const rowData: Record<number, any> = {};

    ws.columns?.forEach((col, cIdx) => {
      if (col?.width) columnData[cIdx] = { w: Math.max(48, Math.round(col.width * 7.5)) };
    });

    const maxR = ws.rowCount || 0;
    const maxC = Math.max(ws.columnCount || 0, ws.actualColumnCount || 0);

    for (let r = 1; r <= maxR; r += 1) {
      const row = ws.getRow(r);
      if (row.height) rowData[r - 1] = { h: Math.round(row.height * 1.33) };
      row.eachCell({ includeEmpty: false }, (cell, colNum) => {
        let resolvedFormula: string | undefined;
        try {
          if (typeof cell.formula === 'string' && cell.formula) resolvedFormula = cell.formula;
        } catch { /* ignore shared formula getter errors */ }
        const extracted = extractExcelCell(cell.value, resolvedFormula);
        const s: Record<string, any> = {};
        if (cell.font?.name) s.ff = cell.font.name;
        if (cell.font?.bold) s.bl = 1;
        if (cell.font?.italic) s.it = 1;
        if (cell.font?.underline) s.ul = { s: 1 };
        if (cell.font?.strike) s.st = { s: 1 };
        if (cell.font?.size) s.fs = cell.font.size;
        const fg = argbToHex((cell.font?.color as { argb?: string } | undefined)?.argb);
        if (fg) s.cl = { rgb: fg };
        const fill = cell.fill as { type?: string; fgColor?: { argb?: string } } | undefined;
        if (fill?.type === 'pattern') {
          const bg = argbToHex(fill.fgColor?.argb);
          if (bg) s.bg = { rgb: bg };
        }
        if (cell.alignment?.horizontal === 'left') s.ht = 1;
        if (cell.alignment?.horizontal === 'center') s.ht = 2;
        if (cell.alignment?.horizontal === 'right') s.ht = 3;
        if (cell.alignment?.vertical === 'top') s.vt = 1;
        if (cell.alignment?.vertical === 'middle') s.vt = 2;
        if (cell.alignment?.vertical === 'bottom') s.vt = 3;
        if (cell.alignment?.wrapText) s.tb = 3;
        if (typeof cell.numFmt === 'string' && cell.numFmt && cell.numFmt !== 'General') {
          s.n = { pattern: cell.numFmt };
        }
        if (cell.border && typeof cell.border === 'object') {
          const bd: Record<string, { s: number; cl: { rgb: string } }> = {};
          const mapSide = (side: any, key: 't' | 'b' | 'l' | 'r') => {
            if (side?.style) {
              bd[key] = { s: borderStyleToUniver(side.style), cl: { rgb: argbToHex(side.color?.argb) || '#d1d5db' } };
            }
          };
          mapSide(cell.border.top, 't');
          mapSide(cell.border.bottom, 'b');
          mapSide(cell.border.left, 'l');
          mapSide(cell.border.right, 'r');
          if (Object.keys(bd).length) s.bd = bd;
        }

        if (!cellData[r - 1]) cellData[r - 1] = {};
        cellData[r - 1][colNum - 1] = {
          ...extracted,
          ...(Object.keys(s).length ? { s } : {}),
        };
      });
    }

    const merges = (ws.model as { merges?: string[] })?.merges || [];
    const mergeData = merges.flatMap((range) => {
      const [sRef, eRef] = range.split(':');
      if (!sRef || !eRef) return [];
      const s = parseCellRef(sRef);
      const e = parseCellRef(eRef);
      if (!s || !e) return [];
      return [{ startRow: s.row, endRow: e.row, startColumn: s.col, endColumn: e.col }];
    });

    sheets[id] = {
      id,
      name: ws.name || `Sheet${index + 1}`,
      rowCount: Math.max(100, maxR + 30),
      columnCount: Math.max(26, maxC + 6),
      cellData,
      columnData,
      rowData,
      mergeData,
    };
  });

  if (!sheetOrder.length) {
    sheetOrder.push('sheet-1');
    sheets['sheet-1'] = { id: 'sheet-1', name: 'Sheet1', rowCount: 100, columnCount: 26, cellData: {} };
  }

  return {
    id: `wb-${attachment.path}`,
    name: attachment.name,
    appVersion: '3.0.0-alpha',
    locale: LocaleType.ZH_CN,
    styles: {},
    sheetOrder,
    sheets,
  };
}

function snapshotToCsv(snapshot: Record<string, any>): string {
  const firstId = snapshot.sheetOrder?.[0] || Object.keys(snapshot.sheets || {})[0];
  const sheet = snapshot.sheets?.[firstId];
  if (!sheet) return '';
  const cellData = sheet.cellData || {};
  let maxRow = -1;
  let maxCol = -1;
  for (const rKey of Object.keys(cellData)) {
    const r = Number(rKey);
    const cols = cellData[rKey] || {};
    for (const cKey of Object.keys(cols)) {
      const cell = cols[cKey];
      if (cell && (cell.v !== undefined && cell.v !== null && cell.v !== '' || cell.f)) {
        maxRow = Math.max(maxRow, r);
        maxCol = Math.max(maxCol, Number(cKey));
      }
    }
  }
  if (maxRow < 0) return '';
  const rows: string[][] = [];
  for (let r = 0; r <= maxRow; r += 1) {
    const line: string[] = [];
    for (let c = 0; c <= maxCol; c += 1) {
      const cell = cellData[r]?.[c];
      const val = cell?.v ?? '';
      line.push(val === null || val === undefined ? '' : String(val));
    }
    rows.push(line);
  }
  return serializeCsvRows(rows);
}

async function snapshotToXlsxBytes(snapshot: Record<string, any>): Promise<Uint8Array> {
  const ExcelMod = await import('exceljs');
  const ExcelJS = ExcelMod.default ?? ExcelMod;
  const wb = new ExcelJS.Workbook();
  const globalStyles = snapshot.styles || {};
  const order: string[] = snapshot.sheetOrder || Object.keys(snapshot.sheets || {});

  for (const id of order) {
    const sheet = snapshot.sheets?.[id];
    if (!sheet) continue;
    const ws = wb.addWorksheet(sheet.name || 'Sheet');
    const colData = sheet.columnData || {};
    for (const [cKey, cfg] of Object.entries(colData) as Array<[string, { w?: number }]>) {
      if (cfg?.w) ws.getColumn(Number(cKey) + 1).width = Math.max(6, Number((cfg.w / 7.5).toFixed(1)));
    }
    const cellData = sheet.cellData || {};
    for (const [rKey, rowMap] of Object.entries(cellData) as Array<[string, Record<string, any>]>) {
      const excelRow = ws.getRow(Number(rKey) + 1);
      for (const [cKey, cell] of Object.entries(rowMap || {})) {
        if (!cell) continue;
        const excelCell = excelRow.getCell(Number(cKey) + 1);
        if (cell.f) {
          excelCell.value = { formula: String(cell.f).replace(/^=/, ''), result: cell.v };
        } else if (cell.v !== undefined) {
          excelCell.value = cell.v;
        }
        const styleObj = typeof cell.s === 'string' ? globalStyles[cell.s] : cell.s;
        if (styleObj && typeof styleObj === 'object') {
          const font: Record<string, any> = {};
          if (styleObj.bl === 1) font.bold = true;
          if (styleObj.it === 1) font.italic = true;
          if (styleObj.fs) font.size = styleObj.fs;
          const clArgb = hexToArgb(styleObj.cl?.rgb);
          if (clArgb) font.color = { argb: clArgb };
          if (Object.keys(font).length) excelCell.font = font;
          const bgArgb = hexToArgb(styleObj.bg?.rgb);
          if (bgArgb) {
            excelCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bgArgb } };
          }
          const alignment: Record<string, any> = {};
          if (styleObj.ht === 1) alignment.horizontal = 'left';
          if (styleObj.ht === 2) alignment.horizontal = 'center';
          if (styleObj.ht === 3) alignment.horizontal = 'right';
          if (styleObj.tb === 3) alignment.wrapText = true;
          if (Object.keys(alignment).length) excelCell.alignment = alignment;
          if (typeof styleObj.n?.pattern === 'string' && styleObj.n.pattern) {
            excelCell.numFmt = styleObj.n.pattern;
          }
        }
      }
    }
    for (const m of sheet.mergeData || []) {
      try {
        ws.mergeCells(m.startRow + 1, m.startColumn + 1, m.endRow + 1, m.endColumn + 1);
      } catch { /* Ignore overlapping merge definitions */ }
    }
  }

  const buf = await wb.xlsx.writeBuffer();
  return new Uint8Array(buf as ArrayBuffer);
}

export default function SpreadsheetWorkspace({
  attachment,
  library,
  scheme,
  paper = 'white',
  onSaved,
  onDirtyChange,
  onNotice,
  saveSignal,
}: EditorWorkspaceProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const univerApiRef = useRef<any>(null);
  const dirtyRef = useRef(false);
  const revisionRef = useRef(attachment.revision || '');
  revisionRef.current = attachment.revision || revisionRef.current;
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');

  const isLegacyXls = attachment.ext === '.xls';
  const useDark = paper === 'theme' && scheme === 'dark';
  const useDarkRef = useRef(useDark);
  useDarkRef.current = useDark;
  const paperRef = useRef(paper);
  paperRef.current = paper;

  useEffect(() => {
    if (isLegacyXls) {
      setLoading(false);
      setErr('旧版二进制 .xls 格式不支持内置编辑，请用系统应用打开或另存为 .xlsx。');
      return;
    }
    let disposed = false;
    let instance: { dispose: () => void } | null = null;
    let cmdSub: { dispose?: () => void } | null = null;
    setLoading(true);
    setErr('');
    dirtyRef.current = false;
    onDirtyChange(false);

    async function mount() {
      const wbData = await attachmentToWorkbookData(attachment);
      if (disposed || !containerRef.current) return;
      containerRef.current.innerHTML = '';

      const { univer, univerAPI } = createUniver({
        locale: LocaleType.ZH_CN,
        locales: {
          [LocaleType.ZH_CN]: mergeLocales(UniverPresetSheetsCoreZhCN),
        },
        theme: buildUniverTheme(paperRef.current, useDarkRef.current),
        darkMode: useDarkRef.current,
        presets: [
          UniverSheetsCorePreset({
            container: containerRef.current,
          }),
        ],
      });
      instance = univer;
      univerApiRef.current = univerAPI;
      univerAPI.createWorkbook(wbData);

      // Mark dirty only on real user-initiated editing COMMANDs (CommandType.COMMAND === 0).
      // Internal MUTATIONs (type 2, such as async formula recalculation on open) and UI OPERATIONs (type 1)
      // must NOT mark a freshly opened workbook as unsaved.
      let armed = false;
      window.setTimeout(() => { armed = true; }, 600);
      const READONLY_SHEET_CMD = /^sheet\.command\.(copy|scroll|zoom|select|activate|focus|move-selection|set-selections|set-worksheet-active|set-zoom|toggle-gridlines)/i;
      const onCmd = (cmd: { id?: string; type?: number }) => {
        if (!armed || disposed) return;
        const id = String(cmd?.id || '');
        if (cmd?.type !== undefined && cmd.type !== 0) return;
        const isUserEdit = (id.startsWith('sheet.command.') && !READONLY_SHEET_CMD.test(id))
          || id === 'univer.command.undo'
          || id === 'univer.command.redo';
        if (isUserEdit && !dirtyRef.current) {
          dirtyRef.current = true;
          onDirtyChange(true);
        }
      };
      if (typeof univerAPI.addEvent === 'function' && univerAPI.Event?.CommandExecuted) {
        cmdSub = univerAPI.addEvent(univerAPI.Event.CommandExecuted, onCmd);
      } else if (typeof (univerAPI as any).onCommandExecuted === 'function') {
        cmdSub = (univerAPI as any).onCommandExecuted(onCmd);
      }

      if (!disposed) setLoading(false);
    }

    void mount().catch((cause) => {
      if (!disposed) {
        setErr(message(cause));
        setLoading(false);
      }
    });

    return () => {
      disposed = true;
      univerApiRef.current = null;
      try { cmdSub?.dispose?.(); } catch { /* ignore */ }
      try { instance?.dispose(); } catch { /* ignore */ }
    };
  }, [attachment.path, attachment.revision, isLegacyXls]);

  useEffect(() => {
    try {
      const api = univerApiRef.current;
      if (!api) return;
      api.toggleDarkMode?.(useDark);
      api.setTheme?.(buildUniverTheme(paper, useDark));
    } catch { /* ignore */ }
  }, [paper, useDark]);

  const performSave = useCallback(async () => {
    const api = univerApiRef.current;
    if (!api || !dirtyRef.current || isLegacyXls) return;
    try {
      const wb = api.getActiveWorkbook?.();
      if (!wb) return;
      const snapshot = wb.save();
      if (attachment.ext === '.csv') {
        const csvText = snapshotToCsv(snapshot);
        const res = await saveAttachmentText({
          path: attachment.path,
          text: csvText,
          revision: revisionRef.current,
          library,
        });
        if (res.status === 'conflict') {
          setErr('磁盘上的 CSV 已被外部修改，请重新打开后再保存。');
          return;
        }
        revisionRef.current = res.attachment.revision || '';
        dirtyRef.current = false;
        onDirtyChange(false);
        onSaved(revisionRef.current, res.attachment.size, undefined, csvText);
        onNotice?.('CSV 表格已保存');
      } else {
        const bytes = await snapshotToXlsxBytes(snapshot);
        const res = await saveAttachmentBytes({
          path: attachment.path,
          bytes,
          revision: revisionRef.current,
          library,
        });
        if (res.status === 'conflict') {
          setErr('磁盘上的 Excel 已被外部修改，请重新打开后再保存。');
          return;
        }
        revisionRef.current = res.attachment.revision || '';
        dirtyRef.current = false;
        onDirtyChange(false);
        onSaved(revisionRef.current, res.attachment.size, bytes);
        onNotice?.('Excel 工作簿已保存');
      }
    } catch (cause) {
      setErr(message(cause));
    }
  }, [attachment.ext, attachment.path, isLegacyXls, library, onDirtyChange, onNotice, onSaved]);

  useEffect(() => {
    if (saveSignal > 0) void performSave();
  }, [saveSignal, performSave]);

  return (
    <div className="doc-viewer-body is-spreadsheet">
      {err && <div className="error-strip" role="alert"><AlertTriangle size={14} /><span>{err}</span></div>}
      {loading && <div className="note-rendering">正在启动电子表格引擎…</div>}
      {!isLegacyXls && <div ref={containerRef} className="notes-univer-host" data-paper={paper} />}
    </div>
  );
}
