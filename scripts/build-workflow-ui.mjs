#!/usr/bin/env node
/**
 * Builds `src/workflow-studio-ui/` (React + @xyflow/react + @dagrejs/dagre + lucide-react + mermaid)
 * into fully offline static assets at `packages/workflow-studio/extension/ui/`.
 *
 * Resolves build packages from local `node_modules` first, falling back to sibling
 * `../pi-studio/node_modules` so plugin UI can be rebuilt cleanly without duplicating installs.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UI_SRC = path.join(ROOT, 'src/workflow-studio-ui');
const OUT_DIR = path.join(ROOT, 'packages/workflow-studio/extension/ui');

const localNodeModules = path.join(ROOT, 'node_modules');
const siblingNodeModules = path.resolve(ROOT, '../pi-studio/node_modules');
const depRoot = fs.existsSync(path.join(localNodeModules, 'vite'))
  ? localNodeModules
  : siblingNodeModules;

if (!fs.existsSync(path.join(depRoot, 'vite'))) {
  throw new Error('未找到 vite 依赖，请在 pi-studio-plugins 或相邻 pi-studio 目录执行 pnpm install');
}

const depRequire = createRequire(path.join(depRoot, '_resolve.cjs'));
const viteEntry = pathToFileURL(depRequire.resolve('vite')).href;
const reactPluginEntry = pathToFileURL(depRequire.resolve('@vitejs/plugin-react')).href;
const { build } = await import(viteEntry);
const { default: react } = await import(reactPluginEntry);

// Resolve bare package imports cleanly even when node_modules lives in sibling ../pi-studio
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

console.log(`✓ Built workflow-studio offline UI -> ${path.relative(ROOT, OUT_DIR)}`);
