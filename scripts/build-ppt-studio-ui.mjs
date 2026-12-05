#!/usr/bin/env node
/**
 * Builds `src/ppt-studio-ui/` into fully offline static assets at
 * `packages/ppt-studio/extension/ui/`, and optionally bundles `pptxgenjs`
 * into a standalone zero-dependency CJS module at
 * `packages/ppt-studio/extension/vendor/pptxgen.cjs`.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UI_SRC = path.join(ROOT, 'src/ppt-studio-ui');
const OUT_DIR = path.join(ROOT, 'packages/ppt-studio/extension/ui');
const VENDOR_OUT = path.join(ROOT, 'packages/ppt-studio/extension/vendor/pptxgen.cjs');

const localNodeModules = path.join(ROOT, 'node_modules');
const siblingNodeModules = path.resolve(ROOT, '../pi-studio/node_modules');
const depRoot = fs.existsSync(path.join(localNodeModules, 'vite'))
  ? localNodeModules
  : siblingNodeModules;

if (!fs.existsSync(path.join(depRoot, 'vite'))) {
  throw new Error('未找到 vite 依赖，请在 pi-studio-plugins 或相邻 pi-studio 目录执行 pnpm install');
}

const depRequire = createRequire(path.join(depRoot, '_resolve.cjs'));
const viteResolved = depRequire.resolve('vite');
const viteEntry = pathToFileURL(viteResolved).href;
const reactPluginEntry = pathToFileURL(depRequire.resolve('@vitejs/plugin-react')).href;

async function bundlePptxGen() {
  const candidates = [
    path.join(ROOT, 'node_modules/pptxgenjs/dist/pptxgen.cjs.js'),
    path.resolve(ROOT, '../agent-skills/skills/ppt-authoring/node_modules/pptxgenjs/dist/pptxgen.cjs.js'),
  ];
  const entry = candidates.find((p) => fs.existsSync(p));
  if (!entry) {
    if (fs.existsSync(VENDOR_OUT)) {
      console.log(`• Kept existing standalone vendor bundle -> ${path.relative(ROOT, VENDOR_OUT)}`);
      return;
    }
    throw new Error('未找到 pptxgenjs，请安装或确保 vendor/pptxgen.cjs 存在');
  }
  const viteRequire = createRequire(viteResolved);
  const esbuild = viteRequire('esbuild');
  fs.mkdirSync(path.dirname(VENDOR_OUT), { recursive: true });
  await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    minify: true,
    outfile: VENDOR_OUT,
    external: ['node:*'],
  });
  console.log(`✓ Bundled standalone pptxgenjs -> ${path.relative(ROOT, VENDOR_OUT)}`);
}

if (process.argv.includes('--vendor-only')) {
  await bundlePptxGen();
  process.exit(0);
}

if (process.argv.includes('--with-vendor') || !fs.existsSync(VENDOR_OUT)) {
  await bundlePptxGen();
}

const { build } = await import(viteEntry);
const { default: react } = await import(reactPluginEntry);

function resolveSiblingDeps() {
  return {
    name: 'pi-plugins-resolve-deps',
    enforce: 'pre',
    resolveId(source) {
      if (source.startsWith('.') || source.startsWith('/') || source.startsWith('\0') || source.startsWith('node:')) {
        return null;
      }
      try {
        return depRequire.resolve(source);
      } catch {
        return null;
      }
    },
  };
}

await build({
  configFile: false,
  base: './',
  root: UI_SRC,
  plugins: [resolveSiblingDeps(), react()],
  build: {
    target: 'es2022',
    outDir: OUT_DIR,
    emptyOutDir: true,
    assetsInlineLimit: 0,
  },
});

console.log(`✓ Built ppt-studio offline UI -> ${path.relative(ROOT, OUT_DIR)}`);
