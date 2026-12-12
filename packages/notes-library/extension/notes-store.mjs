import { constants, watch } from 'node:fs';
import fs from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import appearanceSpec from './appearance.json' with { type: 'json' };

export const SECTIONS = [
  { id: 'inbox', name: '00 Inbox', aliases: ['inbox', '收件箱'] },
  { id: 'projects', name: '01 Projects', aliases: ['projects', 'project', '项目'] },
  { id: 'areas', name: '02 Areas', aliases: ['areas', 'area', '领域'] },
  { id: 'resources', name: '03 Resources', aliases: ['resources', 'resource', '资源', '知识'] },
  { id: 'archive', name: '04 Archive', aliases: ['archive', 'archives', '归档'] },
  { id: 'assets', name: '90 Assets', aliases: ['assets', 'attachments', '附件'] },
  { id: 'system', name: '99 System', aliases: ['system', '系统'] },
];

const IMAGES = {
  '.png': 'image/png', '.gif': 'image/gif', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.avif': 'image/avif', '.svg': 'image/svg+xml',
};
const DOCUMENTS = {
  '.pdf': { kind: 'pdf', mime: 'application/pdf' },
  '.xlsx': { kind: 'spreadsheet', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  '.xls': { kind: 'spreadsheet', mime: 'application/vnd.ms-excel' },
  '.csv': { kind: 'spreadsheet', mime: 'text/csv' },
  '.docx': { kind: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  '.pptx': { kind: 'pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
};
const MAX_NOTE = 2 * 1024 * 1024;
const MAX_IMAGE = 8 * 1024 * 1024;
const MAX_ATTACHMENT = 11 * 1024 * 1024;
const MAX_LOCAL_SCRIPT = 512 * 1024;
const MAX_ENTRIES = 8_000;
const MAX_SEARCH_BYTES = 64 * 1024 * 1024;
const hash = value => createHash('sha256').update(value).digest('hex');
const nameSort = (a, b) => a.localeCompare(b, 'zh-CN', { numeric: true, sensitivity: 'base' });
const lockName = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

export class NotesError extends Error {}

export function noteError(error) {
  if (error instanceof NotesError) return error;
  if (error?.code === 'ENOENT') return new NotesError('文件或目录已移走，或笔记目录不可用。');
  if (error?.code === 'EEXIST') return new NotesError('目标位置已有同名文件或文件夹。');
  if (error?.code === 'EACCES' || error?.code === 'EPERM') return new NotesError('当前没有访问或修改这个文件的权限。');
  return new NotesError('笔记操作未完成。请检查文件是否正在使用，然后重试。');
}

function classify(name) {
  const extension = path.extname(name).toLowerCase();
  if (extension === '.md' || extension === '.markdown') return 'markdown';
  if (extension === '.html' || extension === '.htm') return 'html';
  if (Object.hasOwn(IMAGES, extension)) return 'image';
  if (Object.hasOwn(DOCUMENTS, extension)) return DOCUMENTS[extension].kind;
  return null;
}

function sectionFor(name) {
  const key = name.normalize('NFC').trim().toLowerCase().replace(/^\d+[\s._-]+/, '');
  return SECTIONS.find(section => section.aliases.includes(key));
}

function relativeParts(relative, allowRoot = false) {
  if (allowRoot && relative === '') return [];
  if (typeof relative !== 'string' || !relative || relative.length > 1200 || /[\\:\x00-\x1f]/.test(relative)) {
    throw new NotesError('请选择知识库内的相对路径。');
  }
  const parts = relative.split('/');
  if (parts.length > 30 || parts.some(part => !part || part.startsWith('.') || part === 'node_modules')) {
    throw new NotesError('路径包含隐藏或无效的目录。');
  }
  return parts;
}

function newName(name) {
  if (typeof name !== 'string' || name !== name.trim() || !name || name.length > 160
    || /[<>:"/\\|?*\x00-\x1f]|\.$/.test(name) || name.startsWith('.') || lockName.test(name) || name === 'node_modules') {
    throw new NotesError('请输入有效的文件名或文件夹名。');
  }
  return name;
}

function permittedRoot(candidate) {
  if (typeof candidate !== 'string' || !path.isAbsolute(candidate)) throw new NotesError('请选择一个本地目录。');
  const directory = path.resolve(candidate);
  const home = path.resolve(os.homedir());
  const blocked = ['.pi', '.pi-studio', '.ssh', '.gnupg', '.aws', '.config'].map(name => path.join(home, name));
  const compare = process.platform === 'win32' || process.platform === 'darwin'
    ? value => value.toLowerCase()
    : value => value;
  if (directory === path.parse(directory).root || compare(directory) === compare(home)
    || blocked.some(root => compare(directory) === compare(root) || compare(directory).startsWith(compare(root) + path.sep))) {
    throw new NotesError('请选择一个专用于笔记的文件夹。');
  }
  return directory;
}

async function secureRoot(candidate) {
  const real = permittedRoot(await fs.realpath(permittedRoot(candidate)));
  if (!(await fs.stat(real)).isDirectory()) throw new NotesError('请选择文件夹。');
  return real;
}

async function resolveEntry(root, relative, { missing = false, allowRoot = false } = {}) {
  const parts = relativeParts(relative, allowRoot);
  let absolute = root;
  if (await secureRoot(root) !== root) throw new NotesError('笔记目录位置已改变，请重新选择。');
  let stat;
  for (const [index, part] of parts.entries()) {
    absolute = path.join(absolute, part);
    stat = await fs.lstat(absolute).catch(error => {
      if (missing && index === parts.length - 1 && error.code === 'ENOENT') return null;
      throw error;
    });
    if (!stat) break;
    if (stat.isSymbolicLink() || (!stat.isDirectory() && (index !== parts.length - 1 || !stat.isFile()))) {
      throw new NotesError('知识库不读取链接或非普通文件。');
    }
  }
  return { absolute, stat };
}

async function readBytes(file, limit) {
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit) throw new NotesError('文件过大，无法在知识库内打开。');
    const buffer = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== stat.size) throw new NotesError('文件正在写入，请稍后重试。');
    return { bytes: buffer.subarray(0, offset), stat };
  } finally {
    await handle.close();
  }
}

async function readText(file, limit = MAX_NOTE) {
  const { bytes, stat } = await readBytes(file, limit);
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    return { text, revision: hash(bytes), modifiedAt: stat.mtime.toISOString(), size: bytes.length };
  } catch {
    throw new NotesError('此笔记需要使用 UTF-8 编码。');
  }
}

function textBytes(content) {
  if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > MAX_NOTE) {
    throw new NotesError('笔记需为 UTF-8 文本，大小上限为 2 MB。');
  }
  return content;
}

async function createFile(file, content, mode) {
  const handle = await fs.open(file, 'wx', mode);
  try {
    if (Buffer.isBuffer(content)) await handle.writeFile(content);
    else await handle.writeFile(content, 'utf8');
    await handle.close();
  } catch (error) {
    await handle.close().catch(() => {});
    await fs.unlink(file).catch(() => {});
    throw error;
  }
}

async function replaceFile(file, content, mode, check = async () => true) {
  const temp = path.join(path.dirname(file), '.notes-' + randomUUID() + '.tmp');
  await createFile(temp, content, mode);
  try {
    if (!await check()) return false;
    await fs.rename(temp, file);
    return true;
  } finally {
    await fs.unlink(temp).catch(() => {});
  }
}

// ---- View state (persisted to view.json; localStorage is unavailable inside the sandboxed iframe) ----
const MAX_VIEW_FILE = 256 * 1024;
const MAX_SCROLL_ENTRIES = 200;
const MAX_TABS = 50;
const VIEW_MODES = new Set(['live', 'source']);
const VIEW_TABS = new Set(['outline', 'backlinks']);
const VIEW_PAPERS = new Set(['white', 'warm', 'green', 'theme']);
const VIEW_DEFAULTS = Object.freeze({
  lastPath: '', tabs: [], pinnedTabs: [], mode: 'live', outline: false, outlineTab: 'outline', docPaper: 'white', sidebarOpen: true, expanded: null, scroll: {}, sidebarWidth: null,
});

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function viewText(value, label, maxLength = 1024) {
  if (typeof value !== 'string' || value.length > maxLength || /[\x00-\x1f]/.test(value)) {
    throw new NotesError(`视图状态${label}无效。`);
  }
  return value;
}

/** Strict validation of untrusted view patches; throws NotesError on any malformed field. */
function normalizeView(raw) {
  const source = isPlainObject(raw) ? raw : {};
  const next = { ...VIEW_DEFAULTS, scroll: {} };
  next.lastPath = viewText(source.lastPath ?? '', '路径');
  if (source.tabs !== undefined) {
    if (!Array.isArray(source.tabs) || source.tabs.length > MAX_TABS) throw new NotesError('标签页列表无效。');
    next.tabs = [...new Set(source.tabs.map(item => viewText(item, '标签页路径')).filter(Boolean))];
  } else {
    next.tabs = [];
  }
  const tabSet = new Set(next.tabs);
  if (source.pinnedTabs !== undefined) {
    if (!Array.isArray(source.pinnedTabs) || source.pinnedTabs.length > MAX_TABS) throw new NotesError('固定标签页无效。');
    next.pinnedTabs = [...new Set(source.pinnedTabs.map(item => viewText(item, '固定标签页')).filter(item => tabSet.has(item)))];
  } else {
    next.pinnedTabs = [];
  }
  if (source.mode !== undefined && !VIEW_MODES.has(source.mode)) throw new NotesError('视图模式无效。');
  next.mode = source.mode ?? next.mode;
  if (source.outline !== undefined && typeof source.outline !== 'boolean') throw new NotesError('大纲开关无效。');
  next.outline = source.outline ?? next.outline;
  if (source.outlineTab !== undefined && !VIEW_TABS.has(source.outlineTab)) throw new NotesError('大纲标签无效。');
  next.outlineTab = source.outlineTab ?? next.outlineTab;
  if (source.docPaper !== undefined && !VIEW_PAPERS.has(source.docPaper)) throw new NotesError('纸张颜色无效。');
  next.docPaper = source.docPaper ?? next.docPaper;
  if (source.sidebarOpen !== undefined && typeof source.sidebarOpen !== 'boolean') throw new NotesError('目录栏开关无效。');
  next.sidebarOpen = source.sidebarOpen ?? next.sidebarOpen;
  if (source.expanded !== undefined && source.expanded !== null) {
    if (!Array.isArray(source.expanded) || source.expanded.length > 2000) throw new NotesError('展开目录无效。');
  }
  next.expanded = source.expanded == null ? null : [...new Set(source.expanded.map(item => viewText(item, '目录')))];
  if (source.scroll !== undefined && !isPlainObject(source.scroll)) throw new NotesError('滚动位置无效。');
  if (isPlainObject(source.scroll)) {
    for (const [key, value] of Object.entries(source.scroll)) {
      if (Object.keys(next.scroll).length >= MAX_SCROLL_ENTRIES) break;
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new NotesError('滚动位置无效。');
      next.scroll[viewText(key, '滚动位置', 1100)] = value;
    }
  }
  if (source.sidebarWidth !== undefined && source.sidebarWidth !== null
    && (typeof source.sidebarWidth !== 'number' || !Number.isFinite(source.sidebarWidth) || source.sidebarWidth < 100 || source.sidebarWidth > 2000)) {
    throw new NotesError('目录宽度无效。');
  }
  next.sidebarWidth = source.sidebarWidth == null ? null : Math.round(source.sidebarWidth);
  return next;
}

function mergeView(current, patch) {
  if (!isPlainObject(patch)) throw new NotesError('视图状态无效。');
  const merged = { ...current, ...patch };
  if (patch.scroll !== undefined) {
    if (!isPlainObject(patch.scroll)) throw new NotesError('滚动位置无效。');
    merged.scroll = { ...current.scroll, ...patch.scroll };
    const keys = Object.keys(merged.scroll);
    for (const key of keys.slice(0, Math.max(0, keys.length - MAX_SCROLL_ENTRIES))) delete merged.scroll[key];
  }
  return normalizeView(merged);
}

function localDay(now = new Date()) {
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((part, index) => String(part).padStart(index === 0 ? 4 : 2, '0')).join('-');
}

function noteTemplate(name, format, parent) {
  const title = path.basename(name, path.extname(name));
  if (format === 'html') {
    const escaped = title.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    return '<!doctype html>\n<html lang="zh-CN">\n<head>\n  <meta charset="utf-8">\n  <title>' + escaped
      + '</title>\n</head>\n<body>\n  <h1>' + escaped + '</h1>\n</body>\n</html>\n';
  }
  const day = localDay();
  const status = sectionFor(parent.split('/')[0])?.id === 'projects' ? 'status: active\n' : '';
  return '---\ntitle: ' + JSON.stringify(title) + '\ncreated: ' + day + '\nupdated: ' + day + '\ntags: []\n' + status + '---\n\n# ' + title + '\n';
}

function documentFormat(relative) {
  const format = classify(relative);
  if (format !== 'markdown' && format !== 'html') throw new NotesError('请选择 Markdown 或 HTML 笔记。');
  return format;
}

function entryPath(from, href) {
  if (typeof href !== 'string' || href.length > 1200 || href.startsWith('/') || href.startsWith('\\')) {
    throw new NotesError('只支持库内相对资源。');
  }
  let leaf;
  try { leaf = decodeURIComponent(href.split(/[?#]/, 1)[0]); }
  catch { throw new NotesError('资源链接无效。'); }
  if (!leaf || leaf.startsWith('/') || /[\\:\x00-\x1f]/.test(leaf)) throw new NotesError('资源链接无效。');
  const relative = path.posix.normalize(path.posix.join(path.posix.dirname(from), leaf));
  relativeParts(relative);
  return relative;
}

// ---- Link rewriting for rename / move ----
const LINK_RE = /\[\[([^|\]#\r\n]+)[^\]\r\n]*\]\]|\]\(\s*(?:<([^>\r\n]+)>|([^\s)\r\n]+))/g;
const DOC_EXT_RE = /\.(?:md|markdown|html?)$/i;
const isDocumentKind = kind => kind === 'markdown' || kind === 'html';
const stemOf = relative => relative.replace(DOC_EXT_RE, '');
const baseName = relative => relative.slice(relative.lastIndexOf('/') + 1);

function posixRelative(fromDir, to) {
  if (!fromDir) return to;
  const from = fromDir.split('/');
  const target = to.split('/');
  let common = 0;
  while (common < from.length && common < target.length - 1 && from[common] === target[common]) common += 1;
  return [...Array(from.length - common).fill('..'), ...target.slice(common)].join('/');
}

function applyEdits(text, edits) {
  let out = text;
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  return out;
}

/**
 * Pure planner: given every library entry (documents carry `text`) and the moves that
 * are about to happen, return per-document edits that keep `[[wikilinks]]`, `![[embeds]]`
 * and relative `[links](…)` pointing at the same targets afterwards. Only Markdown
 * documents are treated as referrers; fenced code blocks are left untouched.
 */
export function planLinkRewrites(entries, moves) {
  const mapPath = relative => {
    for (const { from, to } of moves) {
      if (relative === from) return to;
      if (relative.startsWith(from + '/')) return to + relative.slice(from.length);
    }
    return relative;
  };
  const kindOf = new Map();
  const byPath = new Map();
  const byStemPath = new Map();
  const byName = new Map();
  const stemsBefore = new Map();
  const stemsAfter = new Map();
  const push = (map, key, value) => { const list = map.get(key); if (list) list.push(value); else map.set(key, [value]); };
  for (const entry of entries) {
    kindOf.set(entry.path, entry.kind);
    byPath.set(entry.path, entry.path);
    push(byName, baseName(entry.path), entry.path);
    if (isDocumentKind(entry.kind)) {
      byStemPath.set(stemOf(entry.path), entry.path);
      push(stemsBefore, baseName(stemOf(entry.path)), entry.path);
      push(stemsAfter, baseName(stemOf(mapPath(entry.path))), mapPath(entry.path));
    }
  }
  const resolveTarget = (docPath, raw, wiki) => {
    let target = raw;
    try { target = decodeURIComponent(target); } catch { return ''; }
    if (!target) return '';
    if (wiki) {
      if (byPath.has(target)) return byPath.get(target);
      if (byStemPath.has(target)) return byStemPath.get(target);
      const named = byName.get(baseName(target));
      if (named?.length === 1) return named[0];
      const stemmed = stemsBefore.get(baseName(stemOf(target)));
      if (stemmed?.length === 1) return stemmed[0];
      return '';
    }
    if (target.startsWith('/')) {
      const root = target.slice(1);
      return byPath.get(root) ?? byStemPath.get(stemOf(root)) ?? '';
    }
    let resolved;
    try { resolved = entryPath(docPath, target); } catch { return ''; }
    return byPath.get(resolved) ?? byStemPath.get(stemOf(resolved)) ?? '';
  };
  // `[[note]]` can stay a bare stem only while that stem is unique library-wide after the move.
  const wikiTargetAfter = (targetPart, nextPath, kind) => {
    if (!isDocumentKind(kind)) return nextPath;
    const nextStem = baseName(stemOf(nextPath));
    const bareStem = !targetPart.includes('/') && !DOC_EXT_RE.test(targetPart);
    return bareStem && stemsAfter.get(nextStem)?.length === 1 ? nextStem : stemOf(nextPath);
  };
  const encodeLink = url => (/[\s()<>]/.test(url) ? `<${url}>` : url);

  const plan = [];
  for (const doc of entries) {
    if (doc.kind !== 'markdown' || typeof doc.text !== 'string') continue;
    const nextDoc = mapPath(doc.path);
    const nextDir = nextDoc.includes('/') ? nextDoc.slice(0, nextDoc.lastIndexOf('/')) : '';
    const edits = [];
    let offset = 0;
    let fence = '';
    for (const line of doc.text.split('\n')) {
      const marker = /^\s*(`{3,}|~{3,})/.exec(line);
      if (marker) {
        if (!fence) fence = marker[1][0];
        else if (marker[1][0] === fence) fence = '';
      } else if (!fence) {
        LINK_RE.lastIndex = 0;
        let match;
        while ((match = LINK_RE.exec(line))) {
          const start = offset + match.index;
          const end = start + match[0].length;
          let text = '';
          if (match[1] !== undefined) {
            const inner = match[0].slice(2, -2);
            const pipe = inner.indexOf('|');
            const head = pipe === -1 ? inner : inner.slice(0, pipe);
            const alias = pipe === -1 ? null : inner.slice(pipe + 1);
            const hash = head.indexOf('#');
            const targetPart = hash === -1 ? head : head.slice(0, hash);
            const anchor = hash === -1 ? '' : head.slice(hash);
            const target = resolveTarget(doc.path, targetPart, true);
            if (!target) continue;
            const next = mapPath(target);
            // Wiki links are library-relative, so they only change when the target moves or its stem stops being unique.
            const stemClash = next === target
              && !targetPart.includes('/') && !DOC_EXT_RE.test(targetPart)
              && stemsBefore.get(targetPart)?.length === 1 && stemsAfter.get(targetPart)?.length !== 1;
            if (next === target && !stemClash) continue;
            text = `[[${wikiTargetAfter(targetPart, next, kindOf.get(target))}${anchor}${alias === null ? '' : '|' + alias}]]`;
          } else {
            const url = match[2] ?? match[3] ?? '';
            const hash = url.indexOf('#');
            const pathPart = hash === -1 ? url : url.slice(0, hash);
            const anchor = hash === -1 ? '' : url.slice(hash);
            if (!pathPart || /^[a-z][a-z\d+.-]*:/i.test(pathPart)) continue;
            const target = resolveTarget(doc.path, pathPart, false);
            if (!target) continue;
            if (mapPath(target) === target && nextDoc === doc.path) continue;
            text = `](${encodeLink(posixRelative(nextDir, mapPath(target)))}${anchor}`;
          }
          if (text && text !== match[0]) edits.push({ start, end, text });
        }
      }
      offset += line.length + 1;
    }
    if (edits.length) plan.push({ path: doc.path, edits });
  }
  return plan;
}

export async function openNotesStore(dataDirectory) {
  const config = path.join(dataDirectory, 'library.json');
  const saved = await readText(config, 8_192).then(file => JSON.parse(file.text)).catch(() => null);
  let root = '';
  if (saved?.version === 1) {
    try { root = permittedRoot(saved.root); } catch { /* Rebind in the UI when the saved location is invalid. */ }
  }
  const themeIds = new Set(appearanceSpec.themes.map(theme => theme.id));
  const savedTheme = saved?.appearance?.theme;
  const theme = typeof savedTheme === 'string' && Object.hasOwn(appearanceSpec.legacyThemes, savedTheme)
    ? appearanceSpec.legacyThemes[savedTheme] : savedTheme;
  const { minimum, maximum, initial } = appearanceSpec.outline;
  const clampWidth = value => Math.round(Math.min(maximum, Math.max(minimum, value)));
  let appearance = {
    theme: themeIds.has(theme) ? theme : appearanceSpec.defaultTheme,
    outlineWidth: Number.isFinite(saved?.appearance?.outlineWidth) ? clampWidth(saved.appearance.outlineWidth) : initial,
  };
  const viewFile = path.join(dataDirectory, 'view.json');
  let view = await readText(viewFile, MAX_VIEW_FILE)
    .then(({ text }) => normalizeView(JSON.parse(text)))
    .catch(() => normalizeView(null));
  let cache;
  let mutations = Promise.resolve();

  function change(run) {
    const next = mutations.then(run);
    mutations = next.catch(() => {});
    return next;
  }
  function state() {
    return { library: root ? { id: hash(root), name: path.basename(root) } : null };
  }
  function viewAppearance() { return { ...appearance }; }
  function readView() {
    return {
      ...view,
      tabs: [...(view.tabs ?? [])],
      pinnedTabs: [...(view.pinnedTabs ?? [])],
      scroll: { ...view.scroll },
      expanded: view.expanded ? [...view.expanded] : null,
    };
  }
  function setView(patch) {
    return change(async () => {
      const next = mergeView(view, patch);
      if (JSON.stringify(next) === JSON.stringify(view)) return readView();
      await replaceFile(viewFile, JSON.stringify({ version: 1, ...next }) + '\n', 0o600);
      view = next;
      return readView();
    });
  }
  async function persistView(next) {
    await replaceFile(viewFile, JSON.stringify({ version: 1, ...next }) + '\n', 0o600);
    view = next;
  }
  function persistConfig(directory, nextAppearance) {
    return replaceFile(config, JSON.stringify({ version: 1, root: directory || null, appearance: nextAppearance }) + '\n', 0o600);
  }
  function setAppearance(patch) {
    return change(async () => {
      const { theme, outlineWidth } = patch;
      if (theme !== undefined && !themeIds.has(theme)) throw new NotesError('知识库主题无效。');
      if (outlineWidth !== undefined && !Number.isFinite(outlineWidth)) throw new NotesError('大纲宽度无效。');
      const next = { theme: theme ?? appearance.theme, outlineWidth: outlineWidth === undefined
        ? appearance.outlineWidth : clampWidth(outlineWidth) };
      if (next.theme !== appearance.theme || next.outlineWidth !== appearance.outlineWidth) {
        await persistConfig(root, next);
        appearance = next;
      }
      return viewAppearance();
    });
  }
  function selected(library) {
    if (!root) throw new NotesError('请先在知识库面板选择本地目录。');
    if (library && library !== hash(root)) throw new NotesError('笔记目录已切换，请刷新后再试。');
    return root;
  }
  function invalidate() { cache = undefined; }
  function watchLibrary(onChange) {
    if (!root) return undefined;
    const watcher = watch(root, { recursive: true, persistent: false }, (_event, filename) => {
      if (filename && String(filename).split(/[\\/]/).some(part => part.startsWith('.'))) return;
      onChange();
    });
    return watcher;
  }
  async function bind(directory) {
    return change(async () => {
      const next = await secureRoot(directory);
      await persistConfig(next, appearance);
      // Path-bound state belongs to the previous library; keep only layout preferences.
      await persistView(normalizeView({
        mode: view.mode, outline: view.outline, outlineTab: view.outlineTab, docPaper: view.docPaper, sidebarOpen: view.sidebarOpen, sidebarWidth: view.sidebarWidth,
      }));
      root = next;
      invalidate();
      return state();
    });
  }

  async function readObsidianConfig(directory) {
    const obsidianDir = path.join(directory, '.obsidian');
    const dirStat = await fs.lstat(obsidianDir).catch(() => null);
    if (!dirStat?.isDirectory() || dirStat.isSymbolicLink()) {
      return { hasObsidian: false, attachmentFolder: '' };
    }
    let attachmentFolder = '';
    try {
      const appJson = path.join(obsidianDir, 'app.json');
      const stat = await fs.lstat(appJson);
      if (stat.isFile() && !stat.isSymbolicLink() && stat.size <= 64 * 1024) {
        const parsed = JSON.parse((await readText(appJson, 64 * 1024)).text);
        const raw = typeof parsed?.attachmentFolderPath === 'string'
          ? parsed.attachmentFolderPath.replaceAll('\\', '/').replace(/^\/+|\/+$/g, '').trim() : '';
        if (raw && raw !== '.' && !raw.startsWith('./')) {
          relativeParts(raw);
          attachmentFolder = raw;
        }
      }
    } catch { /* Ignore unreadable or custom Obsidian configs. */ }
    return { hasObsidian: true, attachmentFolder };
  }

  async function scan(directory) {
    await resolveEntry(directory, '', { allowRoot: true });
    const entries = [];
    const sections = {};
    let partial = false;
    async function visit(folder, parent = '', depth = 0) {
      if (depth >= 24) { partial = true; return; }
      const rows = (await fs.readdir(folder, { withFileTypes: true })).sort((a, b) => nameSort(a.name, b.name));
      for (const row of rows) {
        if (entries.length >= MAX_ENTRIES) { partial = true; return; }
        const relative = parent ? parent + '/' + row.name : row.name;
        try { relativeParts(relative); } catch { continue; }
        if (row.isDirectory()) {
          const section = !parent && sectionFor(row.name);
          if (section && !sections[section.id]) sections[section.id] = relative;
          entries.push({ path: relative, parent, name: row.name, kind: 'folder', ...(section && { section: section.id }) });
          try { await visit(path.join(folder, row.name), relative, depth + 1); }
          catch (error) {
            if (!['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR'].includes(error.code)) throw error;
            partial = true;
          }
        } else if (row.isFile()) {
          const format = classify(row.name);
          if (format) entries.push({ path: relative, parent, name: row.name, kind: format });
        }
      }
    }
    await visit(directory);
    const { hasObsidian, attachmentFolder } = await readObsidianConfig(directory);
    return { entries, sections, partial, hasObsidian, attachmentFolder };
  }
  function tree(library) {
    const directory = selected(library);
    if (cache?.root === directory && Date.now() - cache.at < 2_000) return cache.value;
    const value = scan(directory);
    cache = { root: directory, value, at: Date.now() };
    value.catch(() => { if (cache?.value === value) invalidate(); });
    return value;
  }
  async function read(relative, library) {
    const directory = selected(library);
    const format = documentFormat(relative);
    const { absolute, stat } = await resolveEntry(directory, relative);
    if (!stat?.isFile()) throw new NotesError('请选择普通文件。');
    return { path: relative, format, ...await readText(absolute) };
  }
  async function search(query, { library, section, signal } = {}) {
    if (typeof query !== 'string' || !query.trim() || query.length > 160) throw new NotesError('请输入 1 到 160 字的搜索词。');
    const directory = selected(library);
    const listing = await tree(library);
    const needle = query.trim().toLocaleLowerCase();
    const parent = section ? listing.sections[section] : '';
    if (section && !parent) return { matches: [], partial: false };
    const candidates = listing.entries.filter(entry => entry.kind !== 'folder' && (!parent || entry.path.startsWith(parent + '/')));
    const winners = [];
    let budget = MAX_SEARCH_BYTES;
    let partial = listing.partial;
    const files = [
      ...candidates.filter(entry => entry.path.toLocaleLowerCase().includes(needle)),
      ...candidates.filter(entry => !entry.path.toLocaleLowerCase().includes(needle)),
    ];
    for (const entry of files) {
      signal?.throwIfAborted();
      if (winners.length >= 80) { partial = true; break; }
      const filenameHit = entry.path.toLocaleLowerCase().includes(needle);
      let excerpt = '';
      let excerptStart = 0;
      let hits = [];
      let matchCount = 0;
      if (budget > 0 && (entry.kind === 'markdown' || entry.kind === 'html')) {
        try {
          const file = await resolveEntry(directory, entry.path);
          if (file.stat.size > budget || file.stat.size > MAX_NOTE) partial = true;
          else {
            const { text, size } = await readText(file.absolute);
            budget -= size;
            // Collect up to 50 hit ranges (whitespace is kept so offsets stay valid for highlighting).
            const haystack = text.toLocaleLowerCase();
            let cursor = 0;
            while (matchCount < 1000) {
              const found = haystack.indexOf(needle, cursor);
              if (found < 0) break;
              matchCount += 1;
              if (hits.length < 50) hits.push({ start: found, end: found + needle.length });
              cursor = found + needle.length;
            }
            if (hits.length) {
              excerptStart = Math.max(0, hits[0].start - 34);
              const excerptEnd = Math.min(text.length, hits[0].end + 114);
              excerpt = text.slice(excerptStart, excerptEnd);
              hits = hits.filter(hit => hit.start >= excerptStart && hit.end <= excerptEnd)
                .map(hit => ({ start: hit.start - excerptStart, end: hit.end - excerptStart }));
            }
          }
        } catch { partial = true; }
      } else if (budget <= 0) partial = true;
      if (filenameHit || excerpt) winners.push({ ...entry, excerpt, excerptStart, hits, matchCount });
    }
    return { matches: winners, partial };
  }
  async function backlinks(relative, { library, signal } = {}) {
    relativeParts(relative);
    const directory = selected(library);
    const { entries } = await tree(library);
    const documents = entries.filter(entry => entry.kind === 'markdown' || entry.kind === 'html');
    const stem = name => name.replace(/\.(?:md|markdown|html?)$/i, '');
    const byPath = new Map(documents.flatMap(entry => [[entry.path, entry.path], [stem(entry.path), entry.path]]));
    const siblings = documents.filter(entry => stem(entry.name) === stem(path.posix.basename(relative)));
    const links = [];
    let budget = MAX_SEARCH_BYTES;
    for (const entry of documents) {
      signal?.throwIfAborted();
      if (links.length >= 80 || budget <= 0) break;
      if (entry.path === relative) continue;
      try {
        const file = await resolveEntry(directory, entry.path);
        if (file.stat.size > budget || file.stat.size > MAX_NOTE) continue;
        const { text, size } = await readText(file.absolute);
        budget -= size;
        const references = text.matchAll(/\[\[([^|\]#\r\n]+)[^\]\r\n]*\]\]|\]\(\s*(?:<([^>\r\n]+)>|([^\s)\r\n]+))/g);
        for (const ref of references) {
          const link = (ref[1] ?? ref[2] ?? ref[3]).trim();
          let linked;
          try { linked = byPath.get(entryPath(entry.path, link)); } catch { continue; }
          if (!linked && ref[1]) linked = byPath.get(link) ?? (siblings.length === 1 && stem(siblings[0].name) === link ? siblings[0].path : '');
          if (linked === relative) { links.push(entry); break; }
        }
      } catch { /* Files can disappear or be replaced while scanning. */ }
    }
    return links;
  }
  async function save({ path: relative, text, revision, library }) {
    return change(async () => {
      const directory = selected(library);
      documentFormat(relative);
      const bytes = textBytes(text);
      const { absolute, stat } = await resolveEntry(directory, relative, { missing: true });
      if (revision === null) {
        if (stat) return { status: 'conflict', current: await read(relative, library) };
        await createFile(absolute, bytes, 0o644);
      } else {
        if (typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision)) throw new NotesError('请先读取当前笔记版本。');
        if (!stat) return { status: 'conflict', current: null };
        const current = await read(relative, library);
        if (current.revision !== revision) return { status: 'conflict', current };
        if (!await replaceFile(absolute, bytes, stat.mode & 0o777, async () => {
          try { return (await read(relative, library)).revision === revision; }
          catch (error) { if (error.code === 'ENOENT') return false; throw error; }
        })) {
          const latest = await read(relative, library).catch(error => {
            if (error.code === 'ENOENT') return null;
            throw error;
          });
          return { status: 'conflict', current: latest };
        }
      }
      invalidate();
      return { status: 'saved', note: await read(relative, library) };
    });
  }
  function create({ parent = '', name, kind, library }) {
    const filename = newName(name);
    const relative = parent ? parent + '/' + filename : filename;
    if (kind === 'folder') return change(async () => {
      const { absolute, stat } = await resolveEntry(selected(library), relative, { missing: true });
      if (stat) throw new NotesError('目标位置已有同名文件或文件夹。');
      await fs.mkdir(absolute);
      invalidate();
      return { path: relative };
    });
    if (kind !== documentFormat(relative)) throw new NotesError('文件名扩展与笔记类型不一致。');
    return save({ path: relative, text: noteTemplate(filename, kind, parent), revision: null, library });
  }
  function draftFile(relative, library) {
    relativeParts(relative);
    documentFormat(relative);
    const directory = path.join(dataDirectory, 'drafts');
    return { directory, file: path.join(directory, hash(selected(library) + '\n' + relative) + '.json') };
  }
  async function readDraft({ path: relative, library }) {
    const { file } = draftFile(relative, library);
    return readText(file, MAX_NOTE * 6 + 512).then(({ text }) => JSON.parse(text)).catch(() => null);
  }
  function writeDraft({ path: relative, library, text, revision }) {
    return change(async () => {
      const { directory, file } = draftFile(relative, library);
      if (text === null) {
        await fs.rm(file, { force: true });
      } else {
        if (typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision)) throw new NotesError('草稿版本无效。');
        await fs.mkdir(directory, { recursive: true, mode: 0o700 });
        await replaceFile(file, JSON.stringify({ text: textBytes(text), revision }), 0o600);
      }
      return true;
    });
  }
  function movable(relative) {
    const [first, second] = relativeParts(relative);
    if (!second && sectionFor(first)) throw new NotesError('PARA 顶层目录作为分类入口保留。');
  }
  /**
   * Transactional move/rename: validate every destination, plan all link rewrites from a
   * fresh scan, then rename and rewrite. Any failure restores rewritten files and renames
   * everything back before rethrowing.
   */
  async function moveItems(items, library) {
    const directory = selected(library);
    // Drop descendants when an ancestor folder is already part of the same move batch.
    const itemPaths = items.map(item => item.path);
    const filteredItems = items.filter(item => !itemPaths.some(other => other !== item.path && item.path.startsWith(other + '/')));
    const planned = [];
    for (const item of filteredItems) {
      movable(item.path);
      const destination = item.parent ? item.parent + '/' + newName(item.name) : newName(item.name);
      if (destination === item.path) continue;
      if (destination.startsWith(item.path + '/')) throw new NotesError('不能移入自己的子目录。');
      const from = await resolveEntry(directory, item.path);
      if (from.stat.isFile() && classify(item.path) !== classify(destination)) {
        throw new NotesError('请保留文件原来的格式扩展名。');
      }
      const to = await resolveEntry(directory, destination, { missing: true });
      const caseOnly = to.stat && from.stat.dev === to.stat.dev && from.stat.ino === to.stat.ino
        && item.path.toLowerCase() === destination.toLowerCase();
      if (to.stat && !caseOnly) throw new NotesError(`目标位置已有同名文件或文件夹：${destination}`);
      planned.push({ ...item, destination, from: from.absolute, to: to.absolute });
    }
    const destinations = new Set(planned.map(item => item.destination.toLowerCase()));
    if (destinations.size !== planned.length) throw new NotesError('多个条目的目标位置相同。');
    const moved = planned.map(item => ({ path: item.path, destination: item.destination }));
    if (!planned.length) return { moved, rewritten: 0, files: [], skipped: [] };

    const listing = await scan(directory);
    const moves = planned.map(item => ({ from: item.path, to: item.destination }));
    const mapPath = relative => {
      for (const { from, to } of moves) {
        if (relative === from) return to;
        if (relative.startsWith(from + '/')) return to + relative.slice(from.length);
      }
      return relative;
    };
    const entries = listing.entries.map(entry => ({ path: entry.path, kind: entry.kind }));
    const docs = new Map();
    const skipped = [];
    for (const entry of entries) {
      if (entry.kind !== 'markdown') continue;
      const file = await resolveEntry(directory, entry.path);
      if (file.stat.size > MAX_NOTE) { skipped.push(entry.path); continue; }
      const { text, revision } = await readText(file.absolute);
      entry.text = text;
      docs.set(entry.path, { text, revision, mode: file.stat.mode & 0o777 });
    }
    const plan = planLinkRewrites(entries, moves);

    const renamed = [];
    const written = [];
    try {
      for (const item of planned) {
        await fs.rename(item.from, item.to);
        renamed.push(item);
      }
      for (const item of plan) {
        const doc = docs.get(item.path);
        const nextAbsolute = path.join(directory, ...mapPath(item.path).split('/'));
        const ok = await replaceFile(nextAbsolute, applyEdits(doc.text, item.edits), doc.mode, async () => {
          try { return (await readText(nextAbsolute)).revision === doc.revision; }
          catch (error) { if (error.code === 'ENOENT') return false; throw error; }
        });
        if (!ok) throw new NotesError(`「${item.path}」在移动期间被外部修改。`);
        written.push({ absolute: nextAbsolute, text: doc.text, mode: doc.mode });
      }
    } catch (error) {
      const failed = [];
      for (const item of written.reverse()) {
        try { await replaceFile(item.absolute, item.text, item.mode); } catch { failed.push(item.absolute); }
      }
      for (const item of renamed.reverse()) {
        try { await fs.rename(item.to, item.from); } catch { failed.push(item.from); }
      }
      invalidate();
      if (failed.length) {
        throw new NotesError(`移动失败，且以下文件未能自动回滚，请手动检查：${failed.map(file => path.basename(file)).join('、')}`);
      }
      throw error;
    }
    invalidate();
    return {
      moved,
      rewritten: plan.reduce((sum, item) => sum + item.edits.length, 0),
      files: plan.map(item => mapPath(item.path)),
      skipped,
    };
  }
  function move({ path, parent = '', name, library }) {
    return change(async () => {
      const result = await moveItems([{ path, parent, name }], library);
      return { path: result.moved[0]?.destination ?? path, rewritten: result.rewritten, files: result.files, skipped: result.skipped };
    });
  }
  async function moveMany({ items = [], library }) {
    if (!Array.isArray(items) || !items.length || items.length > 200) throw new NotesError('请选择 1 到 200 个要移动的条目。');
    return change(() => moveItems(
      items.map(item => ({ path: item.path, parent: typeof item.parent === 'string' ? item.parent : '', name: item.name ?? baseName(item.path) })),
      library,
    ));
  }
  function trash({ path: relative, library }, trashItem) {
    return change(async () => {
      movable(relative);
      const { absolute, stat } = await resolveEntry(selected(library), relative);
      if (!stat.isDirectory() && !classify(relative)) throw new NotesError('请选择库内的笔记、文件夹或可见附件。');
      await trashItem(absolute);
      invalidate();
      return { path: relative };
    });
  }
  function initialize({ library }, spec) {
    return change(async () => {
      const directory = selected(library);
      const listing = await scan(directory);
      let system = listing.sections.system;
      let added = 0;
      for (const section of SECTIONS) {
        if (listing.sections[section.id]) continue;
        const { absolute, stat } = await resolveEntry(directory, section.name, { missing: true });
        if (!stat) { await fs.mkdir(absolute); added++; }
        if (section.id === 'system') system = section.name;
      }
      const relative = system + '/notes-spec.md';
      const file = await resolveEntry(directory, relative, { missing: true });
      if (!file.stat) await createFile(file.absolute, spec, 0o644);
      invalidate();
      return { added, path: relative };
    });
  }
  /**
   * Resolve an embedded asset / attachment reference using:
   * 1) relative path from the referring note,
   * 2) vault-root relative path,
   * 3) configured Obsidian `attachmentFolderPath` or PARA Assets folder,
   * 4) basename lookup across the vault (preferring the Assets section).
   */
  async function resolveAssetPath(directory, from, href, library) {
    if (typeof href !== 'string' || !href.trim() || href.length > 1200) {
      throw new NotesError('资源链接无效。');
    }
    let decoded;
    try { decoded = decodeURIComponent(href.trim().split(/[?#]/, 1)[0]).replaceAll('\\', '/').replace(/^\.\//, ''); }
    catch { throw new NotesError('资源链接无效。'); }
    if (!decoded || /[\x00-\x1f]/.test(decoded)) throw new NotesError('资源链接无效。');

    const tryCandidate = async (relative) => {
      try {
        relativeParts(relative);
        const found = await resolveEntry(directory, relative);
        if (found.stat?.isFile()) return { relative, absolute: found.absolute, stat: found.stat };
      } catch { /* Try next candidate. */ }
      return null;
    };

    // 1. Relative to current note
    if (from && !decoded.startsWith('/')) {
      try {
        const rel = entryPath(from, href);
        const hit = await tryCandidate(rel);
        if (hit) return hit;
      } catch { /* Continue to vault-wide lookup. */ }
    }

    // 2. Vault-root relative path
    const rootRel = decoded.replace(/^\/+/, '');
    const direct = await tryCandidate(rootRel);
    if (direct) return direct;

    // 3. Obsidian attachment folder & PARA Assets fast paths
    const listing = await tree(library);
    const fastFolders = [
      listing.attachmentFolder,
      listing.sections.assets ? `${listing.sections.assets}/Attachments` : '',
      listing.sections.assets ?? '',
    ].filter(Boolean);
    for (const folder of [...new Set(fastFolders)]) {
      const hit = await tryCandidate(`${folder}/${rootRel}`);
      if (hit) return hit;
    }

    // 4. Vault-wide basename match (preferring Assets section)
    const wanted = baseName(rootRel).toLocaleLowerCase();
    const candidates = listing.entries.filter(entry => entry.kind !== 'folder'
      && (entry.path.toLocaleLowerCase() === rootRel.toLocaleLowerCase() || entry.name.toLocaleLowerCase() === wanted));
    const preferred = (listing.sections.assets
      ? candidates.find(entry => entry.path.startsWith(listing.sections.assets + '/'))
      : null) ?? candidates[0];
    if (preferred) {
      const hit = await tryCandidate(preferred.path);
      if (hit) return hit;
    }

    throw new NotesError('找不到指定的库内资源。');
  }

  async function asset({ from = '', href, library }) {
    const root = selected(library);
    if (from) relativeParts(from);
    const { relative, absolute } = await resolveAssetPath(root, from, href, library);
    const extension = path.extname(relative).toLowerCase();
    const imageType = Object.hasOwn(IMAGES, extension) ? IMAGES[extension] : '';
    if (!imageType && extension !== '.css' && extension !== '.js' && extension !== '.mjs') {
      throw new NotesError('此资源格式无法预览。');
    }
    if (extension === '.css') return { path: relative, css: (await readText(absolute, 196_608)).text };
    if (extension === '.js' || extension === '.mjs') return { path: relative, js: (await readText(absolute, MAX_LOCAL_SCRIPT)).text };
    const { bytes } = await readBytes(absolute, MAX_IMAGE);
    return { path: relative, dataUrl: 'data:' + imageType + ';base64,' + bytes.toString('base64') };
  }

  async function assetInfo({ from = '', href, library }) {
    const root = selected(library);
    if (from) relativeParts(from);
    try {
      const { relative, stat } = await resolveAssetPath(root, from, href, library);
      const extension = path.extname(relative).toLowerCase();
      const kind = classify(relative) ?? 'file';
      return {
        exists: true,
        path: relative,
        name: baseName(relative),
        kind,
        ext: extension,
        size: stat.size,
        modifiedAt: stat.mtime.toISOString(),
      };
    } catch {
      return { exists: false, path: '', name: baseName(String(href ?? '')), kind: 'file', ext: '', size: 0, modifiedAt: '' };
    }
  }

  async function readAttachment({ path: relative, library }) {
    const root = selected(library);
    relativeParts(relative);
    const extension = path.extname(relative).toLowerCase();
    const isImage = Object.hasOwn(IMAGES, extension);
    const docMeta = Object.hasOwn(DOCUMENTS, extension) ? DOCUMENTS[extension] : null;
    if (!isImage && !docMeta) throw new NotesError('暂不支持此文件格式的内置预览。');
    const { absolute, stat } = await resolveEntry(root, relative);
    if (!stat?.isFile()) throw new NotesError('请选择普通文件。');
    const limit = isImage ? MAX_IMAGE : MAX_ATTACHMENT;
    if (stat.size > limit) {
      return {
        path: relative,
        name: path.posix.basename(relative),
        kind: isImage ? 'image' : docMeta.kind,
        ext: extension,
        mimeType: isImage ? IMAGES[extension] : docMeta.mime,
        size: stat.size,
        modifiedAt: stat.mtime.toISOString(),
        revision: '',
        tooLarge: true,
        limitBytes: limit,
      };
    }
    const { bytes } = await readBytes(absolute, limit);
    const revision = hash(bytes);
    const mimeType = isImage ? IMAGES[extension] : docMeta.mime;
    if (extension === '.csv') {
      const text = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true }).decode(bytes);
      return {
        path: relative,
        name: path.posix.basename(relative),
        kind: 'spreadsheet',
        ext: extension,
        mimeType,
        size: bytes.length,
        modifiedAt: stat.mtime.toISOString(),
        revision,
        text,
      };
    }
    return {
      path: relative,
      name: path.posix.basename(relative),
      kind: isImage ? 'image' : docMeta.kind,
      ext: extension,
      mimeType,
      size: bytes.length,
      modifiedAt: stat.mtime.toISOString(),
      revision,
      dataUrl: 'data:' + mimeType + ';base64,' + bytes.toString('base64'),
    };
  }

  /** Transactional CAS save for editable attachments (PDF, DOCX, PPTX, XLSX, CSV, Image). */
  async function saveAttachment({ path: relative, dataBase64, text, revision, library }) {
    return change(async () => {
      const root = selected(library);
      relativeParts(relative);
      const extension = path.extname(relative).toLowerCase();
      const isImage = Object.hasOwn(IMAGES, extension);
      const docMeta = Object.hasOwn(DOCUMENTS, extension) ? DOCUMENTS[extension] : null;
      if (!isImage && !docMeta) throw new NotesError('不支持保存此文件类型。');
      if (extension === '.xls') throw new NotesError('旧版二进制 .xls 不支持直接写回，请另存为 .xlsx。');
      if (typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision)) {
        throw new NotesError('请先读取当前文件版本。');
      }
      const { absolute, stat } = await resolveEntry(root, relative, { missing: true });
      if (!stat?.isFile()) return { status: 'conflict', current: null };
      const limit = isImage ? MAX_IMAGE : MAX_ATTACHMENT;
      const bytes = extension === '.csv' && typeof text === 'string'
        ? Buffer.from(text, 'utf8')
        : (typeof dataBase64 === 'string' && dataBase64.length ? Buffer.from(dataBase64, 'base64') : null);
      if (!bytes || !bytes.length) throw new NotesError('保存内容为空。');
      if (bytes.length > limit) {
        throw new NotesError(`文件不能超过 ${Math.round(limit / (1024 * 1024))} MB。`);
      }
      const currentBytes = await readBytes(absolute, limit);
      if (hash(currentBytes.bytes) !== revision) {
        return { status: 'conflict', current: await readAttachment({ path: relative, library }) };
      }
      const ok = await replaceFile(absolute, bytes, stat.mode & 0o777, async () => {
        try { return hash((await readBytes(absolute, limit)).bytes) === revision; }
        catch (error) { if (error.code === 'ENOENT') return false; throw error; }
      });
      if (!ok) {
        const latest = await readAttachment({ path: relative, library }).catch(() => null);
        return { status: 'conflict', current: latest };
      }
      invalidate();
      const nextStat = await fs.stat(absolute);
      return {
        status: 'saved',
        attachment: {
          path: relative,
          name: path.posix.basename(relative),
          kind: isImage ? 'image' : docMeta.kind,
          ext: extension,
          mimeType: isImage ? IMAGES[extension] : docMeta.mime,
          size: bytes.length,
          modifiedAt: nextStat.mtime.toISOString(),
          revision: hash(bytes),
        },
      };
    });
  }
  async function openFile({ path: relative = '', library }, openPath) {
    const directory = selected(library);
    if (!relative) {
      if (await openPath(directory)) throw new NotesError('系统无法打开知识库目录。');
      return true;
    }
    const { absolute, stat } = await resolveEntry(directory, relative);
    if (stat.isDirectory()) {
      if (await openPath(absolute)) throw new NotesError('系统无法打开这个文件夹。');
      return true;
    }
    if (!stat.isFile() || !classify(relative)) throw new NotesError('请选择笔记、文件夹或可见附件。');
    if (await openPath(absolute)) throw new NotesError('系统无法打开这个文件。');
    return true;
  }
  async function revealFile({ path: relative = '', library }, showItemInFolder) {
    const directory = selected(library);
    if (!relative) {
      showItemInFolder(directory);
      return true;
    }
    const { absolute, stat } = await resolveEntry(directory, relative);
    if (!stat.isDirectory() && !classify(relative)) throw new NotesError('请选择库内的笔记、文件夹或可见附件。');
    showItemInFolder(absolute);
    return true;
  }
  async function copyFullPath({ path: relative = '', library }, writeClipboard) {
    const directory = selected(library);
    if (!relative) {
      writeClipboard(directory);
      return true;
    }
    const { absolute, stat } = await resolveEntry(directory, relative);
    if (!stat.isDirectory() && !classify(relative)) throw new NotesError('请选择库内的笔记、文件夹或可见附件。');
    writeClipboard(absolute);
    return true;
  }
  /** Store an uploaded attachment (base64 from the sandboxed UI) under the Assets section, never clobbering. */
  async function uploadAsset({ name, parent: requestedParent, dataBase64, library }) {
    return change(async () => {
      const directory = selected(library);
      const filename = newName(name);
      const kind = classify(filename);
      if (!kind) throw new NotesError('不支持此文件类型。');
      if (typeof dataBase64 !== 'string' || !dataBase64.length) throw new NotesError('上传内容为空。');
      const bytes = Buffer.from(dataBase64, 'base64');
      if (!bytes.length) throw new NotesError('上传内容为空。');
      if (bytes.length > (kind === 'image' ? MAX_IMAGE : MAX_ATTACHMENT)) {
        throw new NotesError(kind === 'image' ? '图片不能超过 8 MB。' : '附件不能超过 11 MB。');
      }
      let parent = requestedParent;
      if (typeof parent !== 'string') {
        const listing = await tree(library);
        if (listing.attachmentFolder) {
          parent = listing.attachmentFolder;
        } else if (listing.sections.assets) {
          const attachmentsSub = `${listing.sections.assets}/Attachments`;
          const subStat = await resolveEntry(directory, attachmentsSub, { missing: true }).catch(() => null);
          if (subStat?.stat?.isDirectory()) {
            parent = attachmentsSub;
          } else {
            const now = new Date();
            parent = `${listing.sections.assets}/${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, '0')}`;
          }
        } else {
          parent = '';
        }
      }
      if (parent) {
        // Create the folder one validated level at a time (resolveEntry requires every ancestor to exist).
        let current = '';
        for (const part of relativeParts(parent)) {
          current = current ? `${current}/${part}` : part;
          const level = await resolveEntry(directory, current, { missing: true });
          if (!level.stat) await fs.mkdir(level.absolute, 0o755);
          else if (!level.stat.isDirectory()) throw new NotesError('目标路径不是文件夹。');
        }
      }
      const extension = path.extname(filename);
      const stem = filename.slice(0, filename.length - extension.length);
      let candidate = filename;
      for (let attempt = 1; attempt <= 99; attempt += 1) {
        const destination = parent ? `${parent}/${candidate}` : candidate;
        const to = await resolveEntry(directory, destination, { missing: true });
        if (to.stat) { candidate = `${stem} ${attempt + 1}${extension}`; continue; }
        await fs.mkdir(path.dirname(to.absolute), { recursive: true });
        await createFile(to.absolute, bytes, 0o644);
        invalidate();
        return { path: destination, parent, name: candidate, kind };
      }
      throw new NotesError('同名文件过多，请先整理后再试。');
    });
  }
  function duplicate({ path: relative, parent: requestedParent, library }) {
    return change(async () => {
      const directory = selected(library);
      const kind = classify(relative);
      if (!kind) throw new NotesError('仅支持为笔记或可见附件创建副本。');
      const from = await resolveEntry(directory, relative);
      if (!from.stat.isFile()) throw new NotesError('仅支持为文件创建副本。');
      const parent = typeof requestedParent === 'string' ? requestedParent
        : path.posix.dirname(relative) === '.' ? '' : path.posix.dirname(relative);
      if (parent) {
        const target = await resolveEntry(directory, parent);
        if (!target.stat.isDirectory()) throw new NotesError('目标文件夹不存在。');
      }
      const basename = path.posix.basename(relative);
      const ext = path.posix.extname(basename);
      const stem = ext ? basename.slice(0, -ext.length) : basename;
      for (let attempt = 1; attempt <= 99; attempt += 1) {
        const candidateName = attempt === 1 ? `${stem} 副本${ext}` : `${stem} 副本 ${attempt}${ext}`;
        const destination = parent ? `${parent}/${newName(candidateName)}` : newName(candidateName);
        const to = await resolveEntry(directory, destination, { missing: true });
        if (to.stat) continue;
        try {
          await fs.copyFile(from.absolute, to.absolute, constants.COPYFILE_EXCL);
          invalidate();
          return { path: destination, parent, name: candidateName, kind };
        } catch (error) {
          if (error?.code === 'EEXIST') continue;
          throw error;
        }
      }
      throw new NotesError('该位置已有过多同名副本，请先整理后再试。');
    });
  }
  return { state, viewAppearance, setAppearance, readView, setView, invalidate, watchLibrary, bind, tree, read, readAttachment, saveAttachment, search, backlinks, save, create, move, moveMany, duplicate, trash, initialize, uploadAsset,
    asset, assetInfo, openFile, revealFile, copyFullPath, readDraft, writeDraft };
}
