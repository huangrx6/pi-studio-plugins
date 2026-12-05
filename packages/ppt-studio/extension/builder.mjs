import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { normalizeStyle, sanitizeHex6, validateSlideEntry } from './presets.mjs';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = path.join(HERE, 'scripts');
const VENDOR_PPTXGEN = path.join(HERE, 'vendor/pptxgen.cjs');

let cachedPptxGen = null;
let cachedEnvInfo = null;
let cachedPythonBin = null;

/**
 * Electron GUI apps on macOS inherit a minimal PATH (/usr/bin:/bin) missing
 * Homebrew, /usr/local/bin, and LibreOffice. Enrich PATH for all child processes.
 */
function buildEnhancedEnv() {
  const extraPaths = process.platform === 'darwin'
    ? [
      '/opt/homebrew/bin',
      '/opt/homebrew/sbin',
      '/usr/local/bin',
      '/Applications/LibreOffice.app/Contents/MacOS',
      path.join(os.homedir(), '.local/bin'),
      '/Library/Frameworks/Python.framework/Versions/Current/bin',
    ]
    : ['/usr/local/bin', path.join(os.homedir(), '.local/bin')];

  const existing = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const merged = [...new Set([...extraPaths, ...existing])].join(path.delimiter);
  return { ...process.env, PATH: merged };
}

async function resolvePythonBinary(force = false) {
  if (cachedPythonBin && !force) return cachedPythonBin;
  const env = buildEnhancedEnv();
  const candidates = process.platform === 'darwin'
    ? [
      '/opt/homebrew/bin/python3',
      '/usr/local/bin/python3',
      '/Library/Frameworks/Python.framework/Versions/Current/bin/python3',
      'python3',
      '/usr/bin/python3',
    ]
    : ['python3', 'python'];

  let firstWorking = null;
  for (const bin of candidates) {
    if (bin.startsWith('/') && !fs.existsSync(bin)) continue;
    try {
      await execFileAsync(bin, ['-c', 'import pptx, PIL, lxml'], { env, timeout: 6_000 });
      cachedPythonBin = bin;
      return bin;
    } catch {
      if (!firstWorking) {
        try {
          await execFileAsync(bin, ['--version'], { env, timeout: 4_000 });
          firstWorking = bin;
        } catch {
          // ignore
        }
      }
    }
  }
  cachedPythonBin = firstWorking || 'python3';
  return cachedPythonBin;
}

function getPptxGen() {
  if (!cachedPptxGen) {
    cachedPptxGen = require(VENDOR_PPTXGEN);
  }
  return cachedPptxGen;
}

function luminance(hex) {
  const n = parseInt(hex, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function onColor(bgHex, light = 'FFFFFF', dark = '1F2937') {
  return luminance(bgHex) < 150 ? light : dark;
}

function getImageDimensions(imgPath) {
  const buf = fs.readFileSync(imgPath);
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) break;
      const marker = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if (marker === 0xc0 || marker === 0xc2) {
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
  }
  return null;
}

function fitRectPreserveRatio(box, imgPath) {
  const dims = getImageDimensions(imgPath);
  if (!dims || !dims.width || !dims.height) return box;
  const origRatio = dims.width / dims.height;
  const boxRatio = box.w / box.h;
  let w = box.w;
  let h = box.h;
  if (origRatio > boxRatio) h = w / origRatio;
  else w = h * origRatio;
  return {
    x: Number((box.x + (box.w - w) / 2).toFixed(4)),
    y: Number((box.y + (box.h - h) / 2).toFixed(4)),
    w: Number(w.toFixed(4)),
    h: Number(h.toFixed(4)),
  };
}

class Grid {
  constructor(style) {
    const g = style.grid || {};
    this.width = style.size?.width || 13.333;
    this.height = style.size?.height || 7.5;
    this.cols = g.columns || 12;
    this.marginX = g.marginX ?? 0.6;
    this.marginTop = g.marginTop ?? 0.5;
    this.gutter = g.gutter ?? 0.3;
    this.contentW = this.width - this.marginX * 2;
    this.colW = (this.contentW - this.gutter * (this.cols - 1)) / this.cols;
    this.header = g.header || { y: 0.5, h: 1.0 };
    this.body = g.body || { y: 1.8, h: 4.8 };
    this.footer = g.footer || { y: 6.8, h: 0.3 };
  }

  span(startCol, spanCols) {
    const x = this.marginX + (startCol - 1) * (this.colW + this.gutter);
    const w = spanCols * this.colW + (spanCols - 1) * this.gutter;
    return { x: Number(x.toFixed(4)), w: Number(w.toFixed(4)) };
  }

  equalColumns(n, gap = this.gutter) {
    const w = (this.contentW - gap * (n - 1)) / n;
    return Array.from({ length: n }, (_, i) => ({
      x: Number((this.marginX + i * (w + gap)).toFixed(4)),
      w: Number(w.toFixed(4)),
    }));
  }
}

async function runPython(scriptName, args = [], timeout = 60_000) {
  const scriptPath = path.join(SCRIPTS_DIR, scriptName);
  const pyBin = await resolvePythonBinary();
  const env = buildEnhancedEnv();
  try {
    const { stdout, stderr } = await execFileAsync(pyBin, [scriptPath, ...args], {
      env,
      timeout,
      maxBuffer: 8 * 1024 * 1024,
    });
    return { ok: true, code: 0, stdout: stdout || '', stderr: stderr || '', pyBin };
  } catch (error) {
    return {
      ok: false,
      code: typeof error.code === 'number' ? error.code : 1,
      stdout: error.stdout || '',
      stderr: error.stderr || error.message || '',
      pyBin,
    };
  }
}

export async function checkEnvironment(force = false) {
  if (cachedEnvInfo && !force) return cachedEnvInfo;
  const pyBin = await resolvePythonBinary(force);
  const fallback = {
    checkedAt: Date.now(),
    pythonBin: pyBin,
    pythonOk: false,
    depsOk: false,
    sofficeAvailable: false,
    pdftoppmAvailable: false,
    recommendedFont: process.platform === 'darwin' ? 'PingFang SC' : process.platform === 'win32' ? 'Microsoft YaHei' : 'Noto Sans CJK SC',
    cjkFonts: [],
    raw: null,
  };
  const res = await runPython('check_env.py', ['--json'], 20_000);
  if (res.stdout) {
    try {
      const parsed = JSON.parse(res.stdout);
      const pyModules = parsed.python_modules || parsed.python?.modules || {};
      const binaries = parsed.binaries || {};
      const sofficeOk = Boolean(binaries.soffice?.available ?? parsed.soffice?.available ?? parsed.libreoffice);
      const pdftoppmOk = Boolean(binaries.pdftoppm?.available ?? parsed.pdftoppm?.available ?? parsed.poppler);
      const depsOk = Boolean(
        (pyModules.pptx ?? pyModules['python-pptx'] ?? parsed.python_deps?.['python-pptx']) !== false
        && (pyModules.PIL ?? pyModules.Pillow ?? parsed.python_deps?.Pillow) !== false
        && (pyModules.lxml ?? parsed.python_deps?.lxml) !== false,
      );
      const detectedFont = parsed.recommended_font || parsed.fonts?.recommended_font;
      const recommendedFont = (detectedFont && detectedFont !== 'Arial') ? detectedFont : fallback.recommendedFont;
      cachedEnvInfo = {
        checkedAt: Date.now(),
        pythonBin: pyBin,
        pythonOk: true,
        depsOk,
        sofficeAvailable: sofficeOk,
        pdftoppmAvailable: pdftoppmOk,
        recommendedFont,
        cjkFonts: parsed.cjk_fonts || parsed.fonts?.cjk_fonts || [],
        raw: parsed,
      };
      return cachedEnvInfo;
    } catch {
      // ignore parse failure
    }
  }
  cachedEnvInfo = fallback;
  return cachedEnvInfo;
}

/**
 * Sanitize model-authored SVG and rasterize it into a crisp high-DPI PNG so
 * PowerPoint embeds a distortion-free bitmap while the UI shows vector clarity.
 */
export function sanitizeSvgMarkup(rawSvg) {
  let svg = String(rawSvg || '').trim();
  if (!svg.includes('<svg')) {
    throw new Error('SVG 内容必须包含 <svg> 根元素');
  }
  svg = svg
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '');
  if (!/xmlns=/.test(svg)) {
    svg = svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  return svg;
}

export async function rasterizeSvgToPng(svgPath, outPngPath, sizePx = 1600) {
  const env = buildEnhancedEnv();
  const outDir = path.dirname(outPngPath);
  fs.mkdirSync(outDir, { recursive: true });

  // 1. macOS native WebKit/CoreGraphics qlmanage (fast, full PingFang SC support)
  if (process.platform === 'darwin' && fs.existsSync('/usr/bin/qlmanage')) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppt-svg-ql-'));
    try {
      await execFileAsync('/usr/bin/qlmanage', ['-t', '-s', String(sizePx), '-o', tmpDir, svgPath], { env, timeout: 25_000 });
      const generated = path.join(tmpDir, `${path.basename(svgPath)}.png`);
      if (fs.existsSync(generated)) {
        // qlmanage pads output to a 1:1 square (often with opaque white or transparent margins);
        // auto-crop matching outer corner padding via ImageChops.difference to preserve SVG aspect ratio.
        const pyBin = await resolvePythonBinary();
        try {
          await execFileAsync(pyBin, [
            '-c',
            'import sys; from PIL import Image, ImageChops; im=Image.open(sys.argv[1]).convert("RGBA"); rgb=im.convert("RGB"); bg=Image.new("RGB", rgb.size, rgb.getpixel((0, rgb.size[1]-1))); bb=ImageChops.difference(rgb, bg).getbbox(); (im.crop(bb) if bb else im).save(sys.argv[2], "PNG")',
            generated,
            outPngPath,
          ], { env, timeout: 10_000 });
        } catch {
          fs.copyFileSync(generated, outPngPath);
        }
        return { ok: true, method: 'qlmanage', pngPath: outPngPath };
      }
    } catch {
      // fall through
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // 2. rsvg-convert (Linux / Homebrew librsvg)
  try {
    await execFileAsync('rsvg-convert', ['-w', String(sizePx), '-o', outPngPath, svgPath], { env, timeout: 20_000 });
    if (fs.existsSync(outPngPath)) {
      return { ok: true, method: 'rsvg-convert', pngPath: outPngPath };
    }
  } catch {
    // fall through
  }

  // 3. LibreOffice headless fallback
  try {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppt-svg-lo-'));
    try {
      await execFileAsync('soffice', ['--headless', '--convert-to', 'png', '--outdir', tmpDir, svgPath], { env, timeout: 30_000 });
      const candidate = path.join(tmpDir, `${path.basename(svgPath, path.extname(svgPath))}.png`);
      if (fs.existsSync(candidate)) {
        fs.copyFileSync(candidate, outPngPath);
        return { ok: true, method: 'soffice', pngPath: outPngPath };
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  } catch {
    // fall through
  }

  return { ok: false, method: 'none', pngPath: null };
}

async function ensureIconPng(iconSpec, colorHex, cacheDir) {
  if (!iconSpec) return null;
  if (fs.existsSync(iconSpec)) return path.resolve(iconSpec);
  const safeName = `${String(iconSpec).replace(/[^a-zA-Z0-9_-]/g, '_')}_${colorHex}.png`;
  const outPath = path.join(cacheDir, safeName);
  if (fs.existsSync(outPath)) return outPath;
  fs.mkdirSync(cacheDir, { recursive: true });
  const res = await runPython('render_builtin_icon.py', [
    '--icon', String(iconSpec),
    '--color', colorHex,
    '--size', '256',
    '--out', outPath,
  ], 15_000);
  return res.ok && fs.existsSync(outPath) ? outPath : null;
}

function resolveAsset(spec, deckDir) {
  if (!spec) return null;
  if (fs.existsSync(spec)) return path.resolve(spec);
  if (deckDir) {
    const rel = path.resolve(deckDir, spec);
    if (fs.existsSync(rel)) return rel;
  }
  return null;
}

function createHelpers(pptx, style, grid, iconMap) {
  const C = {
    bg: sanitizeHex6(style.colors.bg, 'FFFFFF'),
    surface: sanitizeHex6(style.colors.surface, 'F4F6F9'),
    border: sanitizeHex6(style.colors.border, 'DCE3EC'),
    text: sanitizeHex6(style.colors.text, '1F2937'),
    muted: sanitizeHex6(style.colors.muted, '64748B'),
    primary: sanitizeHex6(style.colors.primary, '1B365D'),
    secondary: sanitizeHex6(style.colors.secondary, '3B6EA5'),
    accent: sanitizeHex6(style.colors.accent, 'D97706'),
  };
  C.onPrimary = onColor(C.primary);
  C.onPrimaryMuted = onColor(C.primary, 'DCE3EC', C.muted);

  const F = {
    title: style.fonts?.title || style.fonts?.zh || 'PingFang SC',
    body: style.fonts?.body || style.fonts?.zh || 'PingFang SC',
  };

  const R = {
    titleAlign: style.rules?.titleAlign || 'left',
    titleSize: Math.max(36, style.rules?.titleSize || 36),
    coverTitleSize: Math.max(44, style.rules?.coverTitleSize || 44),
    bodySize: Math.max(14, style.rules?.bodySize || 15),
    captionSize: Math.max(10, style.rules?.captionSize || 11),
    cardRadius: style.rules?.cardRadius ?? 0.12,
  };

  function newSlide(bgHex = C.bg) {
    const slide = pptx.addSlide();
    slide.background = { color: bgHex };
    return slide;
  }

  function addHeader(slide, titleText) {
    const full = grid.span(1, grid.cols);
    slide.addText(titleText || '', {
      objectName: 'slide-title',
      isTextBox: true,
      x: full.x,
      y: grid.header.y,
      w: full.w,
      h: grid.header.h,
      fontFace: F.title,
      fontSize: R.titleSize,
      bold: true,
      color: C.primary,
      align: R.titleAlign,
      valign: 'middle',
      margin: 0,
    });
  }

  function addFooter(slide, source, pageNum, totalPages, opts = {}) {
    const ink = opts.color || C.muted;
    const left = grid.span(1, 9);
    const right = grid.span(10, 3);
    if (source) {
      slide.addText(`来源：${source}`, {
        objectName: 'footer-source',
        isTextBox: true,
        x: left.x,
        y: grid.footer.y,
        w: left.w,
        h: grid.footer.h,
        fontFace: F.body,
        fontSize: R.captionSize,
        color: ink,
        align: 'left',
        valign: 'middle',
        margin: 0,
      });
    }
    slide.addText(`${pageNum} / ${totalPages}`, {
      objectName: 'footer-page',
      isTextBox: true,
      x: right.x,
      y: grid.footer.y,
      w: right.w,
      h: grid.footer.h,
      fontFace: F.body,
      fontSize: R.captionSize,
      color: ink,
      align: 'right',
      valign: 'middle',
      margin: 0,
    });
  }

  function addCard(slide, box, { fill = C.surface, lineColor = C.border, name = 'card' } = {}) {
    slide.addShape(pptx.ShapeType.roundRect, {
      objectName: name,
      x: box.x,
      y: box.y,
      w: box.w,
      h: box.h,
      rectRadius: R.cardRadius,
      fill: { color: fill },
      line: { color: lineColor, width: 1 },
    });
  }

  function addIconBadge(slide, x, y, size, iconSpec, badgeFill = C.primary, iconColor = 'FFFFFF', labelText = '') {
    slide.addShape(pptx.ShapeType.ellipse, {
      objectName: 'motif-badge',
      x,
      y,
      w: size,
      h: size,
      fill: { color: badgeFill },
      line: { color: badgeFill, width: 0 },
    });
    const pngPath = iconSpec ? iconMap.get(`${iconSpec}::${iconColor}`) : null;
    if (pngPath && fs.existsSync(pngPath)) {
      const pad = size * 0.22;
      slide.addImage({
        path: pngPath,
        objectName: 'motif-icon',
        x: x + pad,
        y: y + pad,
        w: size - pad * 2,
        h: size - pad * 2,
      });
      return;
    }
    if (labelText) {
      slide.addText(String(labelText), {
        objectName: 'badge-label',
        isTextBox: true,
        x,
        y,
        w: size,
        h: size,
        fontFace: F.title,
        fontSize: Math.max(12, Math.round(size * 26)),
        bold: true,
        color: iconColor,
        align: 'center',
        valign: 'middle',
        margin: 0,
      });
    }
  }

  function addBullets(slide, items, box, { fontSize = R.bodySize, color = C.text, name = 'bullets' } = {}) {
    const list = Array.isArray(items) ? items : [];
    const runs = list.map((line) => ({
      text: String(line),
      options: {
        bullet: true,
        fontFace: F.body,
        fontSize,
        color,
        paraSpaceAfter: 10,
        breakLine: true,
      },
    }));
    if (runs.length === 0) return;
    slide.addText(runs, {
      objectName: name,
      isTextBox: true,
      x: box.x,
      y: box.y,
      w: box.w,
      h: box.h,
      align: 'left',
      valign: 'top',
      margin: 0,
    });
  }

  return { C, F, R, newSlide, addHeader, addFooter, addCard, addIconBadge, addBullets };
}

const PROTOTYPES = {
  cover(h, grid, slots, meta) {
    const slide = h.newSlide(h.C.bg);
    const hasImg = slots.image && fs.existsSync(slots.image);
    const textCol = grid.span(1, 7);

    if (slots.eyebrow) {
      slide.addText(slots.eyebrow, {
        objectName: 'cover-eyebrow', isTextBox: true,
        x: textCol.x, y: 1.45, w: textCol.w, h: 0.45,
        fontFace: h.F.body, fontSize: Math.max(14, h.R.bodySize), bold: true,
        color: h.C.accent, charSpacing: 1.5, align: 'left', valign: 'middle', margin: 0,
      });
    }
    slide.addText(slots.title || '演示文稿标题', {
      objectName: 'cover-title', isTextBox: true,
      x: textCol.x, y: 2.05, w: textCol.w, h: 2.1,
      fontFace: h.F.title, fontSize: h.R.coverTitleSize, bold: true,
      color: h.C.primary, align: 'left', valign: 'middle', margin: 0,
    });
    if (slots.subtitle) {
      slide.addText(slots.subtitle, {
        objectName: 'cover-subtitle', isTextBox: true,
        x: textCol.x, y: 4.45, w: textCol.w, h: 0.95,
        fontFace: h.F.body, fontSize: 19, color: h.C.muted,
        align: 'left', valign: 'top', margin: 0,
      });
    }
    if (slots.meta) {
      slide.addText(slots.meta, {
        objectName: 'cover-meta', isTextBox: true,
        x: textCol.x, y: 5.9, w: textCol.w, h: 0.5,
        fontFace: h.F.body, fontSize: 14, color: h.C.muted,
        align: 'left', valign: 'middle', margin: 0,
      });
    }
    if (hasImg) {
      const imgCol = grid.span(8, 5);
      const fit = fitRectPreserveRatio({ x: imgCol.x, y: 1.15, w: imgCol.w, h: 5.2 }, slots.image);
      slide.addImage({ path: path.resolve(slots.image), ...fit });
    } else {
      // Architectural structured geometric panel (clean editorial keynote feel, 0 overlaps)
      const panelCol = grid.span(9, 4);
      const panel = { x: panelCol.x, y: 1.15, w: panelCol.w, h: 5.2 };
      h.addCard(slide, panel, { fill: h.C.surface, lineColor: h.C.border, name: 'cover-visual-panel' });
      // Structured geometric blocks inside panel (spaced >= 0.35" apart)
      slide.addShape(meta.pptx.ShapeType.roundRect, {
        objectName: 'cover-geo-hero',
        x: panel.x + 0.45, y: panel.y + 0.5, w: panel.w - 0.9, h: 1.9,
        rectRadius: h.R.cardRadius, fill: { color: h.C.primary }, line: { color: h.C.primary, width: 0 },
      });
      slide.addShape(meta.pptx.ShapeType.roundRect, {
        objectName: 'cover-geo-left',
        x: panel.x + 0.45, y: panel.y + 2.75, w: (panel.w - 1.25) * 0.56, h: 1.9,
        rectRadius: h.R.cardRadius, fill: { color: h.C.secondary }, line: { color: h.C.secondary, width: 0 },
      });
      slide.addShape(meta.pptx.ShapeType.roundRect, {
        objectName: 'cover-geo-right',
        x: panel.x + 0.45 + (panel.w - 1.25) * 0.56 + 0.35, y: panel.y + 2.75,
        w: (panel.w - 1.25) * 0.44, h: 1.9,
        rectRadius: h.R.cardRadius, fill: { color: h.C.accent }, line: { color: h.C.accent, width: 0 },
      });
    }
    return slide;
  },

  section(h, grid, slots, meta) {
    const slide = h.newSlide(h.C.primary);
    const numCol = grid.span(1, 3);
    const txtCol = grid.span(4, 9);
    slide.addText(String(slots.number || '01'), {
      objectName: 'section-number', isTextBox: true,
      x: numCol.x, y: 2.3, w: numCol.w, h: 1.6,
      fontFace: h.F.title, fontSize: 72, bold: true, color: h.C.accent,
      align: 'left', valign: 'middle', margin: 0,
    });
    slide.addText(slots.title || '章节标题', {
      objectName: 'section-title', isTextBox: true,
      x: txtCol.x, y: 2.3, w: txtCol.w, h: 1.5,
      fontFace: h.F.title, fontSize: 42, bold: true, color: h.C.onPrimary,
      align: 'left', valign: 'middle', margin: 0,
    });
    if (slots.subtitle) {
      slide.addText(slots.subtitle, {
        objectName: 'section-subtitle', isTextBox: true,
        x: txtCol.x, y: 4.1, w: txtCol.w, h: 1.0,
        fontFace: h.F.body, fontSize: 18, color: h.C.onPrimaryMuted,
        align: 'left', valign: 'top', margin: 0,
      });
    }
    h.addFooter(slide, '', meta.pageNum, meta.totalPages, { color: h.C.onPrimaryMuted });
    return slide;
  },

  statement(h, grid, slots, meta) {
    const slide = h.newSlide(h.C.bg);
    if (slots.title) h.addHeader(slide, slots.title);
    const box = grid.span(1, 12);
    const card = { x: box.x, y: grid.body.y + 0.2, w: box.w, h: grid.body.h - 0.5 };
    h.addCard(slide, card, { fill: h.C.surface, lineColor: h.C.border, name: 'statement-card' });
    slide.addText(slots.statement || '', {
      objectName: slots.title ? 'statement-main' : 'statement-title', isTextBox: true,
      x: card.x + 0.6, y: card.y + 0.6, w: card.w - 1.2, h: 2.2,
      fontFace: h.F.title, fontSize: 36, bold: true, color: h.C.primary,
      align: 'center', valign: 'middle', margin: 0,
    });
    if (slots.supporting) {
      slide.addText(slots.supporting, {
        objectName: 'statement-supporting', isTextBox: true,
        x: card.x + 0.8, y: card.y + 3.0, w: card.w - 1.6, h: 1.0,
        fontFace: h.F.body, fontSize: 17, color: h.C.muted,
        align: 'center', valign: 'top', margin: 0,
      });
    }
    h.addFooter(slide, slots.source, meta.pageNum, meta.totalPages);
    return slide;
  },

  points(h, grid, slots, meta) {
    const slide = h.newSlide(h.C.bg);
    h.addHeader(slide, slots.title);
    const items = Array.isArray(slots.items) ? slots.items : [];
    const n = Math.max(1, items.length);
    const cols = grid.equalColumns(n, 0.35);
    cols.forEach((col, idx) => {
      const it = items[idx] || {};
      const card = { x: col.x, y: grid.body.y, w: col.w, h: grid.body.h };
      h.addCard(slide, card, { name: `point-card-${idx + 1}` });
      const badgeColor = idx === 0 ? h.C.primary : (idx === n - 1 ? h.C.accent : h.C.secondary);
      h.addIconBadge(slide, card.x + 0.3, card.y + 0.32, 0.56, it.icon, badgeColor, 'FFFFFF', `0${idx + 1}`);
      slide.addText(it.heading || '', {
        objectName: `point-head-${idx + 1}`, isTextBox: true,
        x: card.x + 0.3, y: card.y + 1.12, w: card.w - 0.6, h: 0.72,
        fontFace: h.F.title, fontSize: 20, bold: true, color: h.C.primary,
        align: 'left', valign: 'top', margin: 0,
      });
      slide.addText(it.body || '', {
        objectName: `point-body-${idx + 1}`, isTextBox: true,
        x: card.x + 0.3, y: card.y + 1.98, w: card.w - 0.6, h: card.h - 2.28,
        fontFace: h.F.body, fontSize: h.R.bodySize, color: h.C.text,
        align: 'left', valign: 'top', margin: 0,
      });
    });
    h.addFooter(slide, slots.source, meta.pageNum, meta.totalPages);
    return slide;
  },

  split(h, grid, slots, meta) {
    const slide = h.newSlide(h.C.bg);
    h.addHeader(slide, slots.title);
    const imgRight = (slots.imageSide || 'right') !== 'left';
    const textCol = imgRight ? grid.span(1, 6) : grid.span(7, 6);
    const visCol = imgRight ? grid.span(7, 6) : grid.span(1, 6);
    const textCard = { x: textCol.x, y: grid.body.y, w: textCol.w, h: grid.body.h };
    h.addCard(slide, textCard, { name: 'split-text-card' });

    let cursorY = textCard.y + 0.35;
    if (slots.heading) {
      slide.addText(slots.heading, {
        objectName: 'split-heading', isTextBox: true,
        x: textCard.x + 0.35, y: cursorY, w: textCard.w - 0.7, h: 0.6,
        fontFace: h.F.title, fontSize: 22, bold: true, color: h.C.primary,
        align: 'left', valign: 'top', margin: 0,
      });
      cursorY += 0.75;
    }
    const contentBox = { x: textCard.x + 0.35, y: cursorY, w: textCard.w - 0.7, h: textCard.y + textCard.h - cursorY - 0.3 };
    if (Array.isArray(slots.bullets) && slots.bullets.length) {
      h.addBullets(slide, slots.bullets, contentBox, { name: 'split-bullets' });
    } else {
      slide.addText(slots.body || '', {
        objectName: 'split-body', isTextBox: true, ...contentBox,
        fontFace: h.F.body, fontSize: h.R.bodySize, color: h.C.text,
        align: 'left', valign: 'top', margin: 0,
      });
    }

    const visBox = { x: visCol.x, y: grid.body.y, w: visCol.w, h: grid.body.h };
    if (slots.image && fs.existsSync(slots.image)) {
      const fit = fitRectPreserveRatio(visBox, slots.image);
      slide.addImage({ path: path.resolve(slots.image), ...fit });
    } else {
      h.addCard(slide, visBox, { fill: h.C.surface, lineColor: h.C.secondary, name: 'split-visual-card' });
      h.addIconBadge(slide, visBox.x + (visBox.w - 0.86) / 2, visBox.y + 1.0, 0.86, slots.icon || 'fa/FaLayerGroup', h.C.primary, 'FFFFFF');
      slide.addText(slots.visualNote || (slots.imagePrompt ? '配图待替换（已附生图提示词）' : '图示区域'), {
        objectName: 'split-visual-note', isTextBox: true,
        x: visBox.x + 0.45, y: visBox.y + 2.2, w: visBox.w - 0.9, h: 1.9,
        fontFace: h.F.body, fontSize: 15, color: h.C.muted,
        align: 'center', valign: 'top', margin: 0,
      });
    }
    h.addFooter(slide, slots.source, meta.pageNum, meta.totalPages);
    return slide;
  },

  stats(h, grid, slots, meta) {
    const slide = h.newSlide(h.C.bg);
    h.addHeader(slide, slots.title);
    const metrics = Array.isArray(slots.metrics) ? slots.metrics : [];
    const n = Math.max(1, metrics.length);
    const cols = grid.equalColumns(n, 0.35);
    cols.forEach((col, idx) => {
      const m = metrics[idx] || {};
      const card = { x: col.x, y: grid.body.y + 0.15, w: col.w, h: grid.body.h - 0.3 };
      h.addCard(slide, card, { name: `stat-card-${idx + 1}` });
      if (m.icon) {
        h.addIconBadge(slide, card.x + 0.3, card.y + 0.3, 0.5, m.icon, h.C.secondary, 'FFFFFF');
      }
      slide.addText(String(m.value ?? ''), {
        objectName: `stat-value-${idx + 1}`, isTextBox: true,
        x: card.x + 0.3, y: card.y + 1.05, w: card.w - 0.6, h: 1.1,
        fontFace: h.F.title, fontSize: n >= 4 ? 38 : 46, bold: true,
        color: idx === 0 ? h.C.accent : h.C.primary,
        align: 'left', valign: 'middle', margin: 0,
      });
      slide.addText(m.label || '', {
        objectName: `stat-label-${idx + 1}`, isTextBox: true,
        x: card.x + 0.3, y: card.y + 2.3, w: card.w - 0.6, h: 0.65,
        fontFace: h.F.title, fontSize: 18, bold: true, color: h.C.text,
        align: 'left', valign: 'top', margin: 0,
      });
      if (m.detail) {
        slide.addText(m.detail, {
          objectName: `stat-detail-${idx + 1}`, isTextBox: true,
          x: card.x + 0.3, y: card.y + 3.05, w: card.w - 0.6, h: card.h - 3.3,
          fontFace: h.F.body, fontSize: 14, color: h.C.muted,
          align: 'left', valign: 'top', margin: 0,
        });
      }
    });
    h.addFooter(slide, slots.source, meta.pageNum, meta.totalPages);
    return slide;
  },

  chart(h, grid, slots, meta) {
    const slide = h.newSlide(h.C.bg);
    h.addHeader(slide, slots.title);
    const hasNotes = Array.isArray(slots.takeaways) && slots.takeaways.length > 0;
    const chartCol = hasNotes ? grid.span(1, 8) : grid.span(1, 12);
    const typeMap = {
      bar: meta.pptx.ChartType.bar,
      col: meta.pptx.ChartType.bar,
      line: meta.pptx.ChartType.line,
      pie: meta.pptx.ChartType.pie,
      doughnut: meta.pptx.ChartType.doughnut,
    };
    const chartType = typeMap[slots.chartType || 'col'] || meta.pptx.ChartType.bar;
    const chartData = (slots.series || []).map((s) => ({
      name: s.name || 'Series',
      labels: slots.categories || [],
      values: s.values || [],
    }));
    const isStacked = Boolean(slots.stacked);
    const opts = {
      x: chartCol.x, y: grid.body.y, w: chartCol.w, h: grid.body.h,
      chartColors: [h.C.primary, h.C.secondary, h.C.accent, h.C.muted],
      showLegend: chartData.length > 1 || slots.chartType === 'pie' || slots.chartType === 'doughnut',
      legendPos: 'b',
      showValue: true,
      dataLabelPosition: isStacked ? 'ctr' : (chartType === meta.pptx.ChartType.bar ? 'outEnd' : 't'),
      dataLabelFontFace: h.F.body,
      dataLabelFontSize: 11,
      catAxisLabelFontFace: h.F.body,
      catAxisLabelFontSize: 12,
      valAxisLabelFontFace: h.F.body,
      valAxisLabelFontSize: 12,
    };
    if (chartType === meta.pptx.ChartType.bar) {
      opts.barDir = slots.chartType === 'bar' ? 'bar' : 'col';
      if (isStacked) opts.barGrouping = 'stacked';
    }
    slide.addChart(chartType, chartData, opts);
    if (hasNotes) {
      const noteCol = grid.span(9, 4);
      const card = { x: noteCol.x, y: grid.body.y, w: noteCol.w, h: grid.body.h };
      h.addCard(slide, card, { name: 'chart-notes-card' });
      slide.addText(slots.takeawayTitle || '关键洞察', {
        objectName: 'chart-notes-head', isTextBox: true,
        x: card.x + 0.3, y: card.y + 0.3, w: card.w - 0.6, h: 0.55,
        fontFace: h.F.title, fontSize: 19, bold: true, color: h.C.primary,
        align: 'left', valign: 'top', margin: 0,
      });
      h.addBullets(slide, slots.takeaways, {
        x: card.x + 0.3, y: card.y + 1.0, w: card.w - 0.6, h: card.h - 1.3,
      }, { name: 'chart-notes-bullets' });
    }
    h.addFooter(slide, slots.source, meta.pageNum, meta.totalPages);
    return slide;
  },

  compare(h, grid, slots, meta) {
    const slide = h.newSlide(h.C.bg);
    h.addHeader(slide, slots.title);
    const colsData = Array.isArray(slots.columns) ? slots.columns : [];
    const cols = grid.equalColumns(Math.max(2, colsData.length), 0.35);
    cols.forEach((col, idx) => {
      const c = colsData[idx] || {};
      const card = { x: col.x, y: grid.body.y, w: col.w, h: grid.body.h };
      const isHi = Boolean(c.highlight);
      h.addCard(slide, card, {
        fill: h.C.surface,
        lineColor: isHi ? h.C.accent : h.C.border,
        name: `compare-card-${idx + 1}`,
      });
      if (c.tag) {
        slide.addText(c.tag, {
          objectName: `compare-tag-${idx + 1}`, isTextBox: true,
          x: card.x + 0.32, y: card.y + 0.28, w: card.w - 0.64, h: 0.36,
          fontFace: h.F.body, fontSize: 12, bold: true,
          color: isHi ? h.C.accent : h.C.secondary,
          align: 'left', valign: 'middle', margin: 0,
        });
      }
      slide.addText(c.heading || '', {
        objectName: `compare-head-${idx + 1}`, isTextBox: true,
        x: card.x + 0.32, y: card.y + (c.tag ? 0.7 : 0.32), w: card.w - 0.64, h: 0.65,
        fontFace: h.F.title, fontSize: 22, bold: true, color: h.C.primary,
        align: 'left', valign: 'top', margin: 0,
      });
      const bodyY = card.y + (c.tag ? 1.5 : 1.15);
      h.addBullets(slide, c.points || [], {
        x: card.x + 0.32, y: bodyY, w: card.w - 0.64, h: card.y + card.h - bodyY - 0.3,
      }, { name: `compare-bullets-${idx + 1}` });
    });
    h.addFooter(slide, slots.source, meta.pageNum, meta.totalPages);
    return slide;
  },

  process(h, grid, slots, meta) {
    const slide = h.newSlide(h.C.bg);
    h.addHeader(slide, slots.title);
    const steps = Array.isArray(slots.steps) ? slots.steps : [];
    const n = Math.max(1, steps.length);
    const cols = grid.equalColumns(n, 0.32);
    cols.forEach((col, idx) => {
      const st = steps[idx] || {};
      const card = { x: col.x, y: grid.body.y + 0.15, w: col.w, h: grid.body.h - 0.3 };
      h.addCard(slide, card, { name: `process-card-${idx + 1}` });
      const badgeColor = idx === n - 1 ? h.C.accent : (idx === 0 ? h.C.primary : h.C.secondary);
      h.addIconBadge(slide, card.x + 0.24, card.y + 0.28, 0.52, st.icon, badgeColor, 'FFFFFF', st.step || `0${idx + 1}`);
      slide.addText(st.heading || '', {
        objectName: `process-head-${idx + 1}`, isTextBox: true,
        x: card.x + 0.24, y: card.y + 1.0, w: card.w - 0.48, h: 0.8,
        fontFace: h.F.title, fontSize: n >= 5 ? 16 : 19, bold: true, color: h.C.primary,
        align: 'left', valign: 'top', margin: 0,
      });
      slide.addText(st.detail || '', {
        objectName: `process-detail-${idx + 1}`, isTextBox: true,
        x: card.x + 0.24, y: card.y + 1.9, w: card.w - 0.48, h: card.h - 2.15,
        fontFace: h.F.body, fontSize: 14, color: h.C.text,
        align: 'left', valign: 'top', margin: 0,
      });
    });
    h.addFooter(slide, slots.source, meta.pageNum, meta.totalPages);
    return slide;
  },

  table(h, grid, slots, meta) {
    const slide = h.newSlide(h.C.bg);
    h.addHeader(slide, slots.title);
    const headers = Array.isArray(slots.headers) ? slots.headers : [];
    const rows = Array.isArray(slots.rows) ? slots.rows : [];
    const full = grid.span(1, grid.cols);
    const tableRows = [];
    if (headers.length) {
      tableRows.push(headers.map((text) => ({
        text: String(text),
        options: {
          bold: true, fontFace: h.F.title, fontSize: 14,
          color: h.C.onPrimary, fill: { color: h.C.primary }, align: 'left', valign: 'middle',
        },
      })));
    }
    rows.forEach((row, rIdx) => {
      const fillHex = rIdx % 2 === 1 ? h.C.surface : h.C.bg;
      tableRows.push((Array.isArray(row) ? row : []).map((cell) => ({
        text: String(cell),
        options: {
          fontFace: h.F.body, fontSize: 14, color: h.C.text,
          fill: { color: fillHex }, align: 'left', valign: 'middle',
        },
      })));
    });
    const tableH = slots.note ? grid.body.h - 0.8 : grid.body.h;
    if (tableRows.length) {
      slide.addTable(tableRows, {
        x: full.x, y: grid.body.y, w: full.w, h: Math.min(tableH, tableRows.length * 0.55),
        border: { type: 'solid', color: h.C.border, pt: 1 },
        margin: [0.06, 0.1, 0.06, 0.1],
      });
    }
    if (slots.note) {
      slide.addText(slots.note, {
        objectName: 'table-note', isTextBox: true,
        x: full.x, y: grid.body.y + tableH + 0.3, w: full.w, h: 0.45,
        fontFace: h.F.body, fontSize: 14, color: h.C.muted,
        align: 'left', valign: 'middle', margin: 0,
      });
    }
    h.addFooter(slide, slots.source, meta.pageNum, meta.totalPages);
    return slide;
  },

  quote(h, grid, slots, meta) {
    const slide = h.newSlide(h.C.bg);
    const col = grid.span(2, 10);
    slide.addText(`“${slots.quote || ''}”`, {
      objectName: 'quote-title', isTextBox: true,
      x: col.x, y: 1.6, w: col.w, h: 3.1,
      fontFace: h.F.title, fontSize: 36, bold: true, color: h.C.primary,
      align: 'center', valign: 'middle', margin: 0,
    });
    const byline = [slots.author, slots.role].filter(Boolean).join(' · ');
    if (byline) {
      slide.addText(`— ${byline}`, {
        objectName: 'quote-author', isTextBox: true,
        x: col.x, y: 5.05, w: col.w, h: 0.6,
        fontFace: h.F.body, fontSize: 18, color: h.C.muted,
        align: 'center', valign: 'top', margin: 0,
      });
    }
    h.addFooter(slide, slots.source, meta.pageNum, meta.totalPages);
    return slide;
  },

  closing(h, grid, slots, meta) {
    const slide = h.newSlide(h.C.primary);
    const left = grid.span(1, 7);
    const right = grid.span(8, 5);
    slide.addText(slots.title || '谢谢聆听', {
      objectName: 'closing-title', isTextBox: true,
      x: left.x, y: 1.6, w: left.w, h: 1.4,
      fontFace: h.F.title, fontSize: 44, bold: true, color: h.C.onPrimary,
      align: 'left', valign: 'middle', margin: 0,
    });
    if (slots.subtitle) {
      slide.addText(slots.subtitle, {
        objectName: 'closing-subtitle', isTextBox: true,
        x: left.x, y: 3.25, w: left.w, h: 1.0,
        fontFace: h.F.body, fontSize: 18, color: h.C.onPrimaryMuted,
        align: 'left', valign: 'top', margin: 0,
      });
    }
    if (slots.contact) {
      slide.addText(slots.contact, {
        objectName: 'closing-contact', isTextBox: true,
        x: left.x, y: 5.4, w: left.w, h: 0.7,
        fontFace: h.F.body, fontSize: 15, color: h.C.onPrimaryMuted,
        align: 'left', valign: 'middle', margin: 0,
      });
    }
    if (Array.isArray(slots.nextSteps) && slots.nextSteps.length) {
      const card = { x: right.x, y: 1.6, w: right.w, h: 4.5 };
      h.addCard(slide, card, { fill: h.C.bg, lineColor: h.C.border, name: 'closing-next-card' });
      slide.addText('下一步行动', {
        objectName: 'closing-next-head', isTextBox: true,
        x: card.x + 0.35, y: card.y + 0.35, w: card.w - 0.7, h: 0.55,
        fontFace: h.F.title, fontSize: 20, bold: true, color: h.C.primary,
        align: 'left', valign: 'top', margin: 0,
      });
      h.addBullets(slide, slots.nextSteps, {
        x: card.x + 0.35, y: card.y + 1.1, w: card.w - 0.7, h: card.h - 1.4,
      }, { name: 'closing-next-bullets' });
    }
    h.addFooter(slide, '', meta.pageNum, meta.totalPages, { color: h.C.onPrimaryMuted });
    return slide;
  },
};

function collectIcons(slides) {
  const specs = new Set();
  for (const s of slides || []) {
    const slots = s?.slots || {};
    if (slots.icon) specs.add(`${slots.icon}::FFFFFF`);
    for (const item of slots.items || []) if (item?.icon) specs.add(`${item.icon}::FFFFFF`);
    for (const m of slots.metrics || []) if (m?.icon) specs.add(`${m.icon}::FFFFFF`);
    for (const st of slots.steps || []) if (st?.icon) specs.add(`${st.icon}::FFFFFF`);
  }
  return [...specs];
}

export async function buildDeckPptx(deck, deckDir) {
  const slides = Array.isArray(deck.slides) ? deck.slides : [];
  if (slides.length === 0) {
    throw new Error('文稿尚未包含任何幻灯片，请先写入至少 1 页再构建');
  }
  const validationErrors = [];
  slides.forEach((s, idx) => validationErrors.push(...validateSlideEntry(s, idx + 1)));
  if (validationErrors.length > 0) {
    throw new Error(`构建前校验失败：\n- ${validationErrors.join('\n- ')}`);
  }

  const env = await checkEnvironment();
  const style = normalizeStyle(deck.style || {}, env.recommendedFont);
  const iconCacheDir = path.join(deckDir, '.icon-cache');
  const iconMap = new Map();

  for (const entry of collectIcons(slides)) {
    const [iconSpec, iconColor] = entry.split('::');
    const pngPath = await ensureIconPng(iconSpec, iconColor, iconCacheDir);
    if (pngPath) iconMap.set(entry, pngPath);
  }

  const PptxGenJS = getPptxGen();
  const pptx = new PptxGenJS();
  pptx.layout = style.size.layout || 'LAYOUT_WIDE';
  if (deck.title) pptx.title = deck.title;
  if (deck.author) pptx.author = deck.author;

  const grid = new Grid(style);
  const helpers = createHelpers(pptx, style, grid, iconMap);

  slides.forEach((entry, idx) => {
    const renderer = PROTOTYPES[entry.prototype];
    if (!renderer) {
      throw new Error(`第 ${idx + 1} 页包含未知原型「${entry.prototype}」`);
    }
    const slots = { ...(entry.slots || {}) };
    if (slots.image) {
      const resolved = resolveAsset(slots.image, deckDir);
      if (resolved) slots.image = resolved;
      else delete slots.image;
    }
    const slide = renderer(helpers, grid, slots, {
      pptx,
      pageNum: idx + 1,
      totalPages: slides.length,
    });
    if (entry.notes) {
      slide.addNotes(String(entry.notes));
    }
  });

  const outPath = path.join(deckDir, 'deck.pptx');
  fs.mkdirSync(deckDir, { recursive: true });
  await pptx.writeFile({ fileName: outPath });
  const stat = fs.statSync(outPath);
  return { pptxPath: outPath, bytes: stat.size, slideCount: slides.length };
}

export async function runBuildAndQa(deck, deckDir, { renderVisual = true } = {}) {
  const startedAt = Date.now();
  const env = await checkEnvironment();
  const buildInfo = await buildDeckPptx(deck, deckDir);
  const qaDir = path.join(deckDir, 'qa');
  const pagesDir = path.join(qaDir, 'pages');
  fs.mkdirSync(qaDir, { recursive: true });

  // 10.1 Measurement layer
  const measureJsonPath = path.join(qaDir, 'measure.json');
  let measure = {
    available: false,
    passed: false,
    errorCount: 0,
    warningCount: 0,
    issues: [],
    rawOutput: '',
  };
  if (env.pythonOk) {
    const mRes = await runPython('measure_pptx.py', [buildInfo.pptxPath, '--json', measureJsonPath], 45_000);
    if (fs.existsSync(measureJsonPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(measureJsonPath, 'utf8'));
        const issues = [];
        const slideList = Array.isArray(parsed.slides) ? parsed.slides : [];
        for (const s of slideList) {
          const slideNum = s.slide ?? s.page ?? 0;
          for (const err of s.errors || s.issues || []) {
            issues.push({
              slide: err.slide ?? slideNum,
              severity: err.severity || 'error',
              type: err.type || err.kind || 'measure',
              shape: err.shape || err.shape_name || '',
              message: err.message || err.detail || String(err),
              bbox: err.bbox || err.box || (Number.isFinite(err.x) ? { x: err.x, y: err.y, w: err.w, h: err.h } : null),
            });
          }
          for (const warn of s.warnings || []) {
            issues.push({
              slide: warn.slide ?? slideNum,
              severity: 'warning',
              type: warn.type || warn.kind || 'warning',
              shape: warn.shape || warn.shape_name || '',
              message: warn.message || warn.detail || String(warn),
              bbox: warn.bbox || warn.box || null,
            });
          }
        }
        if (issues.length === 0 && Array.isArray(parsed.issues)) {
          for (const err of parsed.issues) {
            issues.push({
              slide: err.slide ?? err.page ?? 0,
              severity: err.severity || 'error',
              type: err.type || err.kind || 'measure',
              shape: err.shape || err.shape_name || '',
              message: err.message || err.detail || String(err),
              bbox: err.bbox || err.box || null,
            });
          }
        }
        const errCount = parsed.error_count ?? parsed.summary?.errors ?? issues.filter((i) => i.severity !== 'warning').length;
        const warnCount = parsed.warning_count ?? parsed.summary?.warnings ?? issues.filter((i) => i.severity === 'warning').length;
        measure = {
          available: true,
          passed: errCount === 0,
          errorCount: errCount,
          warningCount: warnCount,
          issues,
          rawOutput: (mRes.stdout || mRes.stderr || '').slice(0, 2000),
        };
      } catch (e) {
        measure = { available: true, passed: false, errorCount: 1, warningCount: 0, issues: [{ slide: 0, severity: 'error', type: 'parse', shape: '', message: `解析测量报告失败: ${e.message}` }], rawOutput: mRes.stderr || '' };
      }
    } else {
      measure = {
        available: false,
        passed: false,
        errorCount: 1,
        warningCount: 0,
        issues: [{ slide: 0, severity: 'error', type: 'env', shape: '', message: (mRes.stderr || 'Python 依赖 python-pptx/Pillow 未就绪').slice(0, 300) }],
        rawOutput: mRes.stderr || '',
      };
    }
  }

  // 10.5 Final validation (slide_text + office/validate)
  let structure = { available: env.pythonOk, passed: false, textPassed: false, ooxmlPassed: false, textWarnings: [], ooxmlErrors: [], rawText: '', rawValidate: '' };
  if (env.pythonOk) {
    const [tRes, vRes] = await Promise.all([
      runPython('slide_text.py', [buildInfo.pptxPath], 30_000),
      runPython('office/validate.py', [buildInfo.pptxPath], 30_000),
    ]);
    const textWarnings = [];
    const combinedText = `${tRes.stdout}\n${tRes.stderr}`;
    for (const line of combinedText.split('\n')) {
      if (/warn|error|placeholder|todo|tbd|lorem|xxx/i.test(line) && line.trim()) {
        textWarnings.push(line.trim());
      }
    }
    const ooxmlErrors = [];
    if (!vRes.ok) {
      for (const line of `${vRes.stdout}\n${vRes.stderr}`.split('\n')) {
        if (line.trim()) ooxmlErrors.push(line.trim());
      }
    }
    structure = {
      available: true,
      passed: tRes.ok && vRes.ok,
      textPassed: tRes.ok,
      ooxmlPassed: vRes.ok,
      textWarnings: textWarnings.slice(0, 20),
      ooxmlErrors: ooxmlErrors.slice(0, 20),
      rawText: tRes.stdout.slice(0, 2000),
      rawValidate: (vRes.stdout || vRes.stderr).slice(0, 2000),
    };
  }

  // 10.2 Visual rendering (LibreOffice + pdftoppm)
  const pdfPath = path.join(qaDir, 'deck.pdf');
  let visual = {
    available: Boolean(env.sofficeAvailable && env.pdftoppmAvailable),
    rendered: false,
    degradedReason: env.sofficeAvailable && env.pdftoppmAvailable ? '' : '本机未检测到 LibreOffice (soffice) 或 Poppler (pdftoppm)，视觉层降级为前端同构预览 + 测量层/结构校验。',
    pages: [],
    quadrants: {},
    pdfPath: null,
  };

  if (renderVisual && visual.available) {
    fs.rmSync(pagesDir, { recursive: true, force: true });
    fs.mkdirSync(pagesDir, { recursive: true });
    const vRes = await runPython('office/soffice.py', [
      buildInfo.pptxPath,
      '--out-pdf', pdfPath,
      '--png-dir', pagesDir,
      '--dpi', '180',
      '--quadrants',
    ], 120_000);
    if (vRes.ok && fs.existsSync(pagesDir)) {
      const files = fs.readdirSync(pagesDir)
        .filter((f) => /\.png$/i.test(f))
        .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
      const quadDir = path.join(pagesDir, 'quadrants');
      const quadrants = {};
      if (fs.existsSync(quadDir)) {
        const qFiles = fs.readdirSync(quadDir).filter((f) => /\.png$/i.test(f)).sort();
        for (const qf of qFiles) {
          const m = /(\d+)/.exec(qf);
          const slideNum = m ? Number(m[1]) : 0;
          if (slideNum > 0) {
            if (!quadrants[slideNum]) quadrants[slideNum] = [];
            quadrants[slideNum].push(`qa/pages/quadrants/${qf}`);
          }
        }
      }
      visual = {
        available: true,
        rendered: files.length > 0,
        degradedReason: files.length > 0 ? '' : (vRes.stderr || '未能导出渲染 PNG').slice(0, 300),
        pages: files.map((f, idx) => ({
          slide: idx + 1,
          relPath: `qa/pages/${f}`,
          absPath: path.join(pagesDir, f),
        })),
        quadrants,
        pdfPath: fs.existsSync(pdfPath) ? 'qa/deck.pdf' : null,
      };
    } else {
      visual.degradedReason = (vRes.stderr || vRes.stdout || 'LibreOffice 渲染失败').slice(0, 300);
    }
  }

  const qa = {
    runAt: Date.now(),
    durationMs: Date.now() - startedAt,
    deckRevision: deck.revision,
    passed: measure.passed && structure.passed,
    measure,
    structure,
    visual,
  };

  const buildMeta = {
    builtAt: Date.now(),
    slideCount: buildInfo.slideCount,
    pptxBytes: buildInfo.bytes,
    pptxRelPath: 'deck.pptx',
    pptxAbsPath: buildInfo.pptxPath,
    pdfRelPath: visual.pdfPath,
    pdfAbsPath: visual.pdfPath ? pdfPath : null,
  };

  return { qa, buildMeta };
}

export function readDeckFileBase64(deckDir, relPath) {
  const normalized = path.normalize(String(relPath || '')).replace(/^(\.\.(\/|\\|$))+/, '');
  const full = path.resolve(deckDir, normalized);
  if (!full.startsWith(path.resolve(deckDir) + path.sep)) {
    throw new Error('拒绝访问文稿目录之外的路径');
  }
  if (!fs.existsSync(full)) {
    throw new Error(`文件不存在：${normalized}`);
  }
  const buf = fs.readFileSync(full);
  const ext = path.extname(full).toLowerCase();
  const mime = ext === '.pptx'
    ? 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    : ext === '.pdf'
    ? 'application/pdf'
    : ext === '.png'
    ? 'image/png'
    : ext === '.jpg' || ext === '.jpeg'
    ? 'image/jpeg'
    : ext === '.svg'
    ? 'image/svg+xml'
    : 'application/octet-stream';
  return {
    filename: path.basename(full),
    mime,
    bytes: buf.length,
    base64: buf.toString('base64'),
    dataUrl: `data:${mime};base64,${buf.toString('base64')}`,
  };
}
