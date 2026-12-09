import { request, type LocalAsset } from './bridge';
import { splitFrontmatter } from './frontmatter';

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** Collect KaTeX CSS rules from loaded stylesheets so exported HTML/PDF renders formulas offline. */
function collectKatexCss(): string {
  const chunks: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const rules = sheet.cssRules;
      if (!rules) continue;
      for (const rule of Array.from(rules)) {
        const text = rule.cssText;
        if (text.includes('.katex') || text.includes('KaTeX')) {
          chunks.push(text);
        }
      }
    } catch {
      // Cross-origin or inaccessible stylesheets are ignored.
    }
  }
  return chunks.join('\n');
}

const PRINT_STYLES = `
@page { size: A4; margin: 14mm 15mm; }
*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0; padding: 0;
  background: #ffffff; color: #1a1d21;
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", sans-serif;
  font-size: 14px; line-height: 1.72;
  -webkit-print-color-adjust: exact; print-color-adjust: exact;
}
.export-doc { max-width: 780px; margin: 0 auto; padding: 12px 4px 32px; }
h1, h2, h3, h4, h5, h6 {
  color: #111418; font-weight: 650; line-height: 1.32;
  margin: 1.35em 0 0.55em; break-after: avoid; page-break-after: avoid;
}
h1 { font-size: 24px; padding-bottom: 0.3em; border-bottom: 1px solid #e5e7eb; margin-top: 0; }
h2 { font-size: 19px; }
h3 { font-size: 16px; }
p { margin: 0.6em 0; }
a { color: #2563eb; text-decoration: none; }
blockquote {
  margin: 0.9em 0; padding: 0.45em 1em;
  border-left: 3px solid #cbd5e1; background: #f8fafc; color: #475569;
  border-radius: 0 6px 6px 0;
}
pre, code {
  font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
}
code {
  padding: 0.12em 0.36em; border-radius: 4px;
  background: #f1f5f9; color: #be123c; font-size: 0.88em;
}
pre {
  margin: 0.9em 0; padding: 12px 14px; border-radius: 8px;
  background: #f8fafc; border: 1px solid #e2e8f0;
  overflow-x: auto; font-size: 12.5px; line-height: 1.55;
  break-inside: avoid; page-break-inside: avoid;
}
pre code { padding: 0; background: transparent; color: #1e293b; }
table {
  width: 100%; border-collapse: collapse; margin: 1em 0; font-size: 13px;
  break-inside: avoid; page-break-inside: avoid;
}
th, td { border: 1px solid #d1d5db; padding: 7px 10px; text-align: left; vertical-align: top; }
th { background: #f3f4f6; font-weight: 600; }
img {
  display: block; max-width: 100%; height: auto; margin: 0.9em auto;
  border-radius: 6px; break-inside: avoid; page-break-inside: avoid;
}
figure, .typora-image-wrap, .typora-visual-block {
  margin: 0.9em 0; text-align: center; break-inside: avoid; page-break-inside: avoid;
}
.typora-image-caption { display: block; margin-top: 6px; font-size: 12px; color: #64748b; }
.typora-mermaid-svg svg { max-width: 100%; height: auto; }
.typora-embed-card {
  display: flex; align-items: center; gap: 10px; padding: 10px 14px;
  margin: 0.8em 0; border: 1px solid #e2e8f0; border-radius: 8px; background: #f8fafc;
  font-size: 13px; color: #334155;
}
ul, ol { padding-left: 1.6em; margin: 0.55em 0; }
li { margin: 0.25em 0; }
hr { border: 0; border-top: 1px solid #e2e8f0; margin: 1.4em 0; }
ul[data-type="taskList"] { list-style: none; padding-left: 0.2em; }
ul[data-type="taskList"] li { display: flex; align-items: flex-start; gap: 8px; }
`;

async function resolveImageUrl(from: string, href: string, library: string): Promise<string> {
  if (/^(?:https?:|data:|blob:)/i.test(href)) return href;
  try {
    const res = await request<LocalAsset>('asset', { from, href, library });
    return res.dataUrl || '';
  } catch {
    return '';
  }
}

/** Fallback HTML builder when exporting from Source mode (no live ProseMirror DOM mounted). */
async function fallbackMarkdownToHtml(rawMarkdown: string, from: string, library: string): Promise<string> {
  const { body } = splitFrontmatter(rawMarkdown);
  const lines = body.split('\n');
  const out: string[] = [];
  let inCode = false;
  let codeLines: string[] = [];

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      if (!inCode) { inCode = true; codeLines = []; }
      else {
        out.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
        inCode = false;
      }
      continue;
    }
    if (inCode) { codeLines.push(line); continue; }
    const h = /^(#{1,6})\s+(.+)$/.exec(line);
    if (h) { out.push(`<h${h[1].length}>${escapeHtml(h[2])}</h${h[1].length}>`); continue; }
    const wikiImg = /^!\[\[([^\]|]+?)(?:\|([^\]]+))?\]\]\s*$/.exec(line.trim());
    if (wikiImg) {
      const target = wikiImg[1].trim();
      const meta = wikiImg[2]?.trim() || '';
      const width = /^\d+(?:x\d+)?$/.test(meta) ? Number(meta.split('x')[0]) : undefined;
      if (/\.(?:png|gif|jpe?g|webp|avif|svg)$/i.test(target)) {
        const dataUrl = await resolveImageUrl(from, target, library);
        if (dataUrl) {
          out.push(`<figure><img src="${dataUrl}" alt="${escapeHtml(target)}"${width ? ` style="width:${width}px"` : ''} /></figure>`);
          continue;
        }
      }
      out.push(`<div class="typora-embed-card">📎 ${escapeHtml(target)}</div>`);
      continue;
    }
    const mdImg = /^!\[([^\]]*)\]\(([^)]+)\)\s*$/.exec(line.trim());
    if (mdImg) {
      const dataUrl = await resolveImageUrl(from, mdImg[2].trim(), library);
      if (dataUrl) {
        out.push(`<figure><img src="${dataUrl}" alt="${escapeHtml(mdImg[1])}" /></figure>`);
        continue;
      }
    }
    if (!line.trim()) continue;
    out.push(`<p>${escapeHtml(line)}</p>`);
  }
  if (inCode) out.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
  return out.join('\n');
}

export async function buildExportHtml({
  title,
  rawMarkdown,
  from,
  library,
  liveRoot,
}: {
  title: string;
  rawMarkdown: string;
  from: string;
  library: string;
  liveRoot?: HTMLElement | null;
}): Promise<string> {
  let bodyHtml = '';
  const prose = liveRoot?.querySelector('.typora-prosemirror') as HTMLElement | null;
  if (prose) {
    const clone = prose.cloneNode(true) as HTMLElement;
    // Strip interactive editor chrome so exported PDF/HTML is clean publication layout.
    clone.querySelectorAll(
      '.typora-syntax-marker, .typora-code-header, .typora-visual-actions, .typora-visual-source, .typora-embed-actions, .typora-image-actions, button',
    ).forEach(el => el.remove());
    clone.querySelectorAll('[contenteditable]').forEach(el => el.removeAttribute('contenteditable'));
    clone.querySelectorAll('[draggable]').forEach(el => el.removeAttribute('draggable'));
    // Ensure any unresolved relative images get inlined as data URLs.
    const imgs = Array.from(clone.querySelectorAll('img'));
    await Promise.all(imgs.map(async img => {
      const src = img.getAttribute('src') || '';
      if (!src || /^(?:data:|https?:)/i.test(src)) return;
      const dataUrl = await resolveImageUrl(from, src, library);
      if (dataUrl) img.setAttribute('src', dataUrl);
    }));
    bodyHtml = clone.innerHTML;
  } else {
    bodyHtml = await fallbackMarkdownToHtml(rawMarkdown, from, library);
  }

  const katexCss = collectKatexCss();
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(title)}</title>
  <style>${katexCss}\n${PRINT_STYLES}</style>
</head>
<body>
  <article class="export-doc">${bodyHtml}</article>
</body>
</html>`;
}
