#!/usr/bin/env node
/**
 * Seals extension integrity manifests, builds deterministic .zip archives for every
 * official Pi Studio plugin, and outputs:
 * - site/registry.json + site/dist/*.zip + site/icons/*.png + site/index.html (for GitHub Pages)
 * - registry.json (root local-directory registry for local development)
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CATALOG_PATH = path.join(ROOT, 'catalog.json');
const SITE_DIR = path.join(ROOT, 'site');
const DIST_DIR = path.join(SITE_DIR, 'dist');
const ICONS_DIR = path.join(SITE_DIR, 'icons');
const PREVIEWS_SRC_DIR = path.join(ROOT, 'previews');
const PREVIEWS_SITE_DIR = path.join(SITE_DIR, 'previews');
const WEBSITE_SRC_DIR = path.join(ROOT, 'website');

const ZIP_LOCAL_FILE = 0x04034b50;
const ZIP_CENTRAL_DIRECTORY = 0x02014b50;
const ZIP_END_CENTRAL_DIRECTORY = 0x06054b50;
const ZIP_UTF8_FLAG = 0x0800;
const IGNORED_NAMES = new Set(['.DS_Store', '.git', 'node_modules']);

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function walkFiles(rootDir, { exclude = new Set() } = {}) {
  const files = [];
  const stack = [rootDir];
  while (stack.length > 0) {
    const dir = stack.pop();
    const entries = fs.readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name, 'en'));
    for (const entry of entries) {
      if (IGNORED_NAMES.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(rootDir, full).split(path.sep).join('/');
      if (exclude.has(rel)) continue;
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        const content = fs.readFileSync(full);
        files.push({
          path: rel,
          size: content.length,
          sha256: sha256(content),
          content,
        });
      }
    }
  }
  return files.sort((a, b) => a.path.localeCompare(b.path, 'en'));
}

function treeSha256(files) {
  const payload = [...files]
    .sort((a, b) => a.path.localeCompare(b.path, 'en'))
    .map((file) => `${file.path}\0${file.size}\0${file.sha256}\n`)
    .join('');
  return sha256(Buffer.from(payload, 'utf8'));
}

function sealExtensionIntegrity(extensionDir) {
  const files = walkFiles(extensionDir, { exclude: new Set(['integrity.json']) });
  const integrity = {
    schemaVersion: 1,
    algorithm: 'sha256',
    files: files.map(({ path: filePath, sha256: hash, size }) => ({
      path: filePath,
      sha256: hash,
      size,
    })),
  };
  const nextText = `${JSON.stringify(integrity, null, 2)}\n`;
  const target = path.join(extensionDir, 'integrity.json');
  const prevText = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
  if (prevText !== nextText) {
    fs.writeFileSync(target, nextText, 'utf8');
  }
}

function createZipArchive(files) {
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path, 'en'));
  const localParts = [];
  const centralParts = [];
  const time = 0;
  const date = (1 << 5) | 1;
  let offset = 0;

  for (const file of sorted) {
    const nameBuffer = Buffer.from(file.path, 'utf8');
    const crc = zlib.crc32(file.content) >>> 0;
    const deflated = zlib.deflateRawSync(file.content, { level: 9 });
    const useDeflate = deflated.length < file.content.length;
    const method = useDeflate ? 8 : 0;
    const body = useDeflate ? deflated : file.content;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(ZIP_LOCAL_FILE, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(ZIP_UTF8_FLAG, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(time, 10);
    localHeader.writeUInt16LE(date, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(body.length, 18);
    localHeader.writeUInt32LE(file.content.length, 22);
    localHeader.writeUInt16LE(nameBuffer.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(ZIP_CENTRAL_DIRECTORY, 0);
    centralHeader.writeUInt16LE((3 << 8) | 20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(ZIP_UTF8_FLAG, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(time, 12);
    centralHeader.writeUInt16LE(date, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(body.length, 20);
    centralHeader.writeUInt32LE(file.content.length, 24);
    centralHeader.writeUInt16LE(nameBuffer.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    localParts.push(localHeader, nameBuffer, body);
    centralParts.push(centralHeader, nameBuffer);
    offset += localHeader.length + nameBuffer.length + body.length;
  }

  const centralBuffer = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(ZIP_END_CENTRAL_DIRECTORY, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(sorted.length, 8);
  eocd.writeUInt16LE(sorted.length, 10);
  eocd.writeUInt32LE(centralBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuffer, eocd]);
}

function readSkillMeta(skillDir) {
  try {
    const raw = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8');
    const fm = /^---\s*\r?\n([\s\S]*?)\r?\n---/.exec(raw)?.[1] || '';
    const readField = (key) => {
      const m = new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(fm);
      return m ? m[1].trim().replace(/^["']|["']$/g, '') : '';
    };
    return {
      name: readField('name') || path.basename(skillDir),
      description: readField('description'),
    };
  } catch {
    return { name: path.basename(skillDir), description: '' };
  }
}

function summarizeProvides(manifest, packageDir) {
  const provides = manifest.provides || {};
  const result = {};
  if (Array.isArray(provides.mcp) && provides.mcp.length) {
    result.mcp = provides.mcp.map((item) => item.name || String(item)).filter(Boolean);
    result.mcpDetails = provides.mcp
      .filter((item) => item?.name)
      .map((item) => ({
        name: String(item.name),
        ...(typeof item.description === 'string' && item.description.trim()
          ? { description: item.description.trim() }
          : {}),
      }));
  }
  if (Array.isArray(provides.skills) && provides.skills.length) {
    result.skills = provides.skills.map((item) => {
      if (typeof item === 'string') return path.basename(item);
      if (typeof item?.name === 'string' && item.name) return item.name;
      if (typeof item?.path === 'string' && item.path) return path.basename(item.path);
      return '';
    }).filter(Boolean);
    const skillDetails = provides.skills
      .filter((item) => item && typeof item.path === 'string')
      .map((item) => {
        const meta = readSkillMeta(path.join(packageDir, item.path));
        return { path: item.path, name: meta.name, description: meta.description };
      });
    if (skillDetails.length) result.skillDetails = skillDetails;
  }
  if (Array.isArray(provides.cli) && provides.cli.length) {
    result.cli = provides.cli.map((item) => item.id || item.name || String(item)).filter(Boolean);
  }
  if (provides.extension) {
    result.extension = true;
    const extRel = typeof provides.extension?.path === 'string' ? provides.extension.path : 'extension';
    const extManifestPath = path.join(packageDir, extRel, 'pi-studio.extension.json');
    if (fs.existsSync(extManifestPath)) {
      const ext = JSON.parse(fs.readFileSync(extManifestPath, 'utf8'));
      const toolDetails = Array.isArray(ext.contributes?.tools)
        ? ext.contributes.tools
          .filter((tool) => tool?.name)
          .map((tool) => ({ name: String(tool.name), description: String(tool.description || '') }))
        : [];
      const panels = Array.isArray(ext.contributes?.panels)
        ? ext.contributes.panels
          .filter((panel) => panel?.id)
          .map((panel) => ({
            id: String(panel.id),
            title: String(panel.title || panel.id),
            description: String(panel.description || ''),
            slot: String(panel.slot || ''),
            scope: String(panel.view?.scope || ''),
          }))
        : [];
      const commands = Array.isArray(ext.contributes?.commands)
        ? ext.contributes.commands
          .filter((cmd) => cmd?.id)
          .map((cmd) => ({
            id: String(cmd.id),
            title: String(cmd.title || cmd.id),
            description: String(cmd.description || ''),
            placement: String(cmd.placement || ''),
          }))
        : [];
      result.extensionDetails = {
        path: extRel,
        id: String(ext.id || ''),
        name: String(ext.name || ''),
        description: String(ext.description || ''),
        tools: toolDetails.map((tool) => tool.name),
        toolDetails,
        panels,
        commands,
      };
    }
  }
  return result;
}

function renderIndexHtml(registry) {
  const rows = registry.plugins.map((plugin) => {
    const latest = plugin.versions[0];
    const mb = (latest.size / 1024 / 1024).toFixed(2);
    const sizeText = latest.size >= 1024 * 1024 ? `${mb} MB` : `${Math.max(1, Math.round(latest.size / 1024))} KB`;
    return `
      <article class="card">
        <div class="card-head">
          ${plugin.icon ? `<img src="./${plugin.icon}" alt="" width="36" height="36" />` : ''}
          <div>
            <h2>${plugin.name} <span>v${latest.version}</span></h2>
            <code>${plugin.id}</code>
          </div>
        </div>
        <p>${plugin.summary || plugin.description}</p>
        <div class="meta">
          <span>${sizeText}</span>
          <a href="./${latest.download}">下载 ZIP</a>
        </div>
      </article>`;
  }).join('\n');

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${registry.name}</title>
  <style>
    :root { color-scheme: light dark; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif; }
    body { margin: 0; padding: 40px 20px; background: Canvas; color: CanvasText; }
    main { max-width: 820px; margin: 0 auto; }
    h1 { margin: 0 0 8px; font-size: 26px; }
    .lead { margin: 0 0 20px; color: GrayText; }
    .url-box { display: flex; gap: 10px; align-items: center; padding: 12px 14px; border: 1px solid color-mix(in srgb, CanvasText 16%, transparent); border-radius: 10px; margin-bottom: 28px; }
    .url-box code { flex: 1; font-size: 13px; overflow-wrap: anywhere; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 14px; }
    .card { padding: 16px; border: 1px solid color-mix(in srgb, CanvasText 14%, transparent); border-radius: 12px; display: flex; flex-direction: column; gap: 10px; }
    .card-head { display: flex; gap: 10px; align-items: center; }
    .card-head img { border-radius: 8px; }
    .card-head h2 { margin: 0; font-size: 16px; }
    .card-head h2 span { font-size: 12px; font-weight: 500; color: GrayText; margin-left: 4px; }
    .card-head code { font-size: 12px; color: GrayText; }
    .card p { margin: 0; font-size: 13px; line-height: 1.55; color: GrayText; flex: 1; }
    .meta { display: flex; justify-content: space-between; align-items: center; font-size: 12px; color: GrayText; }
    a { color: LinkText; text-decoration: none; }
    a:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <main>
    <h1>${registry.name}</h1>
    <p class="lead">Pi Studio 官方插件源。在 Pi Studio 插件设置中已默认内置，也可通过下方 Registry 地址添加。</p>
    <div class="url-box">
      <code>https://huangrx6.github.io/pi-studio-plugins/registry.json</code>
      <a href="./registry.json">查看 JSON</a>
    </div>
    <section class="grid">${rows}
    </section>
  </main>
</body>
</html>
`;
}

function main() {
  const catalog = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));
  fs.rmSync(SITE_DIR, { recursive: true, force: true });
  fs.mkdirSync(DIST_DIR, { recursive: true });
  fs.mkdirSync(ICONS_DIR, { recursive: true });
  if (fs.existsSync(PREVIEWS_SRC_DIR)) {
    fs.cpSync(PREVIEWS_SRC_DIR, PREVIEWS_SITE_DIR, { recursive: true });
  }

  const remotePlugins = [];
  const localPlugins = [];
  const updatedAt = new Date().toISOString();

  for (const [id, meta] of Object.entries(catalog.plugins)) {
    const packageDir = path.join(ROOT, meta.packageDir);
    const manifestPath = path.join(packageDir, 'pi-studio.plugin.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (manifest.id !== id) {
      throw new Error(`Plugin ID mismatch in ${manifestPath}: expected ${id}, got ${manifest.id}`);
    }

    const extPath = typeof manifest.provides?.extension?.path === 'string'
      ? path.join(packageDir, manifest.provides.extension.path)
      : manifest.provides?.extension
        ? path.join(packageDir, 'extension')
        : '';
    if (extPath && fs.existsSync(extPath)) {
      const extManifest = JSON.parse(fs.readFileSync(path.join(extPath, 'pi-studio.extension.json'), 'utf8'));
      if (extManifest.version !== manifest.version) {
        throw new Error(`Version mismatch for ${id}: plugin=${manifest.version}, extension=${extManifest.version}`);
      }
      sealExtensionIntegrity(extPath);
    }

    const files = walkFiles(packageDir);
    const treeHash = treeSha256(files);
    const zipBuffer = createZipArchive(files);
    const zipHash = sha256(zipBuffer);
    const zipFilename = `${id}-${manifest.version}.zip`;
    fs.writeFileSync(path.join(DIST_DIR, zipFilename), zipBuffer);

    let remoteIcon = '';
    if (manifest.icon) {
      const srcIcon = path.join(packageDir, manifest.icon);
      if (fs.existsSync(srcIcon)) {
        const iconName = `${id}${path.extname(srcIcon)}`;
        fs.copyFileSync(srcIcon, path.join(ICONS_DIR, iconName));
        remoteIcon = `icons/${iconName}`;
      }
    }

    const common = {
      id: manifest.id,
      name: manifest.name,
      publisher: manifest.publisher,
      summary: meta.summary || manifest.description,
      description: meta.description || manifest.description,
      category: manifest.category || 'general',
      ...(meta.homepage ? { homepage: meta.homepage } : {}),
      repository: meta.repository || catalog.repository,
      keywords: Array.isArray(meta.keywords) ? meta.keywords : [],
      ...(meta.media ? { media: meta.media } : {}),
      provides: summarizeProvides(manifest, packageDir),
    };

    remotePlugins.push({
      ...common,
      ...(remoteIcon ? { icon: remoteIcon } : {}),
      versions: [
        {
          version: manifest.version,
          download: `dist/${zipFilename}`,
          sha256: zipHash,
          size: zipBuffer.length,
          publishedAt: meta.publishedAt || updatedAt,
        },
      ],
    });

    localPlugins.push({
      ...common,
      ...(manifest.icon ? { icon: manifest.icon } : {}),
      versions: [
        {
          version: manifest.version,
          packagePath: meta.packageDir,
          sha256: treeHash,
          publishedAt: meta.publishedAt || updatedAt,
        },
      ],
    });

    console.log(`Built ${id}@${manifest.version} -> dist/${zipFilename} (${zipBuffer.length} bytes, zip sha256=${zipHash.slice(0, 12)}…)`);
  }

  const remoteRegistry = {
    schemaVersion: 1,
    name: catalog.name,
    updatedAt,
    plugins: remotePlugins,
  };
  const localRegistry = {
    schemaVersion: 1,
    name: catalog.name,
    updatedAt,
    plugins: localPlugins,
  };

  fs.writeFileSync(path.join(SITE_DIR, 'registry.json'), `${JSON.stringify(remoteRegistry, null, 2)}\n`, 'utf8');
  const registryDataJs = `window.__PI_PLUGINS_REGISTRY__ = ${JSON.stringify(remoteRegistry)};\n`;
  fs.writeFileSync(path.join(SITE_DIR, 'registry-data.js'), registryDataJs, 'utf8');
  if (fs.existsSync(WEBSITE_SRC_DIR)) {
    fs.writeFileSync(path.join(WEBSITE_SRC_DIR, 'registry-data.js'), registryDataJs, 'utf8');
    fs.cpSync(WEBSITE_SRC_DIR, SITE_DIR, { recursive: true });
  } else {
    fs.writeFileSync(path.join(SITE_DIR, 'index.html'), renderIndexHtml(remoteRegistry), 'utf8');
  }
  fs.writeFileSync(path.join(SITE_DIR, '.nojekyll'), '', 'utf8');
  fs.writeFileSync(path.join(ROOT, 'registry.json'), `${JSON.stringify(localRegistry, null, 2)}\n`, 'utf8');
  console.log(`Wrote site/registry.json (${remotePlugins.length} plugins), website assets, and root registry.json`);
}

main();
