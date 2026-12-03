#!/usr/bin/env node
/**
 * Builds `src/notes-library-ui/` into fully offline static assets at
 * `packages/notes-library/extension/ui/`.
 *
 * Resolves packages from local `node_modules` first, falling back to
 * sibling `../pi-studio/node_modules` (including pnpm store entries for
 * `katex` and `remark-math`) while preserving Vite's ESM browser resolution.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire, isBuiltin } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UI_SRC = path.join(ROOT, 'src/notes-library-ui');
const OUT_DIR = path.join(ROOT, 'packages/notes-library/extension/ui');

const localNodeModules = path.join(ROOT, 'node_modules');
const siblingNodeModules = path.resolve(ROOT, '../pi-studio/node_modules');
const depRoot = existsSync(path.join(localNodeModules, 'vite'))
  ? localNodeModules
  : siblingNodeModules;

if (!existsSync(path.join(depRoot, 'vite'))) {
  throw new Error('未找到 vite 依赖，请在 pi-studio-plugins 或相邻 pi-studio 目录执行 pnpm install');
}

const packageRoots = [depRoot];
if (localNodeModules !== depRoot && existsSync(localNodeModules)) {
  packageRoots.push(localNodeModules);
}
const pnpmHoisted = path.join(depRoot, '.pnpm/node_modules');
if (existsSync(pnpmHoisted)) packageRoots.push(pnpmHoisted);
const pnpmDir = path.join(depRoot, '.pnpm');
if (existsSync(pnpmDir)) {
  for (const entry of readdirSync(pnpmDir)) {
    if (entry.startsWith('remark-math@') || entry.startsWith('katex@')) {
      packageRoots.push(path.join(pnpmDir, entry, 'node_modules'));
    }
  }
}

const resolvers = packageRoots.map((dir) => createRequire(path.join(dir, '_resolve.cjs')));
function resolveNodePackage(specifier) {
  for (const req of resolvers) {
    try {
      return req.resolve(specifier);
    } catch {
      // Try next root
    }
  }
  return null;
}

const viteEntry = pathToFileURL(resolveNodePackage('vite')).href;
const reactPluginEntry = pathToFileURL(resolveNodePackage('@vitejs/plugin-react')).href;
const { build } = await import(viteEntry);
const { default: react } = await import(reactPluginEntry);

function findPackageDir(pkgName) {
  for (const root of packageRoots) {
    const candidate = path.join(root, pkgName);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * Redirect bare imports originating inside `src/notes-library-ui/` to the
 * corresponding package directory inside `depRoot`, so Vite itself resolves
 * `exports` / `browser` / `module` fields cleanly (ESM + tree-shaking).
 */
function resolveSiblingDeps() {
  return {
    name: 'pi-notes-resolve-deps',
    async resolveId(source, importer, options) {
      if (
        !source
        || source.startsWith('.')
        || source.startsWith('/')
        || source.startsWith('\0')
        || source.startsWith('node:')
        || isBuiltin(source)
      ) {
        return null;
      }
      const isReactPkg = source === 'react'
        || source.startsWith('react/')
        || source === 'react-dom'
        || source.startsWith('react-dom/');
      // Always pin react & react-dom to depRoot's single React 18 copy so
      // local @tiptap/react never pulls a second React instance into the bundle.
      if (isReactPkg) {
        const reactResolved = createRequire(path.join(depRoot, '_resolve.cjs')).resolve(source);
        return reactResolved;
      }
      // If the importer lives inside depRoot (.pnpm) or localNodeModules,
      // let Vite's native resolver run first so package `exports` & peer versions stay intact.
      if (importer && (importer.startsWith(depRoot) || importer.startsWith(localNodeModules))) {
        const native = await this.resolve(source, importer, { ...options, skipSelf: true });
        if (native) return native;
      }
      // For local packages (e.g. @tiptap/*) imported from UI source, prefer Vite's native
      // ESM exports resolution when the package lives in localNodeModules.
      if (existsSync(localNodeModules)) {
        const parts0 = source.split('?')[0].split('/');
        const name0 = source.startsWith('@') ? `${parts0[0]}/${parts0[1]}` : parts0[0];
        if (!existsSync(path.join(depRoot, name0)) && existsSync(path.join(localNodeModules, name0))) {
          const native = await this.resolve(source, path.join(ROOT, 'package.json'), { ...options, skipSelf: true });
          if (native) return native;
        }
      }
      const qIdx = source.indexOf('?');
      const clean = qIdx >= 0 ? source.slice(0, qIdx) : source;
      const suffix = qIdx >= 0 ? source.slice(qIdx) : '';
      const parts = clean.split('/');
      const pkgName = clean.startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
      const subpath = clean.slice(pkgName.length);
      const pkgDir = findPackageDir(pkgName);
      if (!pkgDir) return null;
      if (subpath) {
        const direct = path.join(pkgDir, subpath.slice(1));
        if (existsSync(direct) && statSync(direct).isFile()) {
          return direct + suffix;
        }
        const resolved = resolveNodePackage(clean);
        return resolved ? resolved + suffix : null;
      }
      const pkgJsonPath = path.join(pkgDir, 'package.json');
      if (existsSync(pkgJsonPath)) {
        try {
          const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
          const browserEntry = typeof pkg.browser === 'string'
            ? pkg.browser
            : typeof pkg.exports?.['.']?.browser === 'string'
              ? pkg.exports['.'].browser
              : typeof pkg.exports?.['.']?.browser?.import === 'string'
                ? pkg.exports['.'].browser.import
                : typeof pkg.module === 'string'
                  ? pkg.module
                  : null;
          if (browserEntry) {
            const candidate = path.join(pkgDir, browserEntry);
            if (existsSync(candidate) && statSync(candidate).isFile()) {
              return candidate + suffix;
            }
          }
        } catch {
          // Fall back to Node resolution
        }
      }
      const resolved = resolveNodePackage(clean);
      return resolved ? resolved + suffix : null;
    },
  };
}

/** Bundle pdfjs-dist CJK CMaps & standard fonts offline inside ui/pdfjs/. */
function pdfjsOfflineAssets() {
  const pkgRoot = path.dirname(resolveNodePackage('pdfjs-dist/package.json'));
  const subdirs = ['cmaps', 'standard_fonts'];
  return {
    name: 'notes-pdfjs-assets',
    generateBundle() {
      for (const subdir of subdirs) {
        const dir = path.join(pkgRoot, subdir);
        if (!existsSync(dir)) continue;
        for (const entry of readdirSync(dir)) {
          const full = path.join(dir, entry);
          if (!statSync(full).isFile()) continue;
          this.emitFile({
            type: 'asset',
            fileName: `pdfjs/${subdir}/${entry}`,
            source: readFileSync(full),
          });
        }
      }
    },
  };
}

await build({
  configFile: false,
  base: './',
  root: UI_SRC,
  plugins: [resolveSiblingDeps(), react(), pdfjsOfflineAssets()],
  build: { target: 'es2022', outDir: OUT_DIR, emptyOutDir: true, assetsInlineLimit: 0 },
});

console.log(`✓ Built standalone Notes Library plugin UI -> ${path.relative(ROOT, OUT_DIR)}`);
