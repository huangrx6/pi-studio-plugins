# Pi Studio Official Plugins

Official plugin marketplace source for [Pi Studio](https://github.com/huangrx6/pi-studio).

## Registry URL

```text
https://huangrx6.github.io/pi-studio-plugins/registry.json
```

Pi Studio includes this HTTPS registry as its built-in official source (`官方精选`). Any plugin update pushed to `main` is automatically validated, sealed, packaged into deterministic `.zip` archives with SHA-256 checksums, and published to GitHub Pages without requiring a Pi Studio desktop release.

## Included Official Plugins

| Plugin | ID | Description |
|---|---|---|
| 任务看板 | `studio.task-board` | 跨工作区全局任务看板，支持分列独立滚动、多项目关联、进展时间线、归档恢复与 AI 日报/周报梳理。 |
| Excalidraw | `studio.excalidraw` | 独立实时白板与架构绘图插件，支持聊天绘图、手动画布与本地导出。 |
| 知识库 | `studio.notes-library` | 本地 PARA 知识库插件，支持 Markdown/HTML 编辑预览、PDF/Office 预览与 AI 检索写入。 |

## Local Development

```sh
# Validate all plugin manifests, integrity files, and built-in tests
node scripts/test-plugins.mjs

# Seal integrity.json, package ZIP archives, and build site/ + local registry.json
node scripts/build-registry.mjs
```

To test local changes in Pi Studio before pushing:
1. Open **插件 → 插件源 → 添加来源**.
2. Choose **本地目录** and point to `packages/` (or choose **Registry JSON** and point to `registry.json`).
