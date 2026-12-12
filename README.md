# Pi Studio Official Plugins

[Pi Studio](https://github.com/huangrx6/pi-studio) 官方精选插件市场源码与 GitHub Pages 发布仓库。

- **插件市场官网**：https://huangrx6.github.io/pi-studio-plugins/
- **官方插件源（Registry JSON）**：`https://huangrx6.github.io/pi-studio-plugins/registry.json`

Pi Studio 桌面端已默认内置该 HTTPS 源（`官方精选`）。任何合入 `main` 分支的插件更新都会由 GitHub Actions 自动完成清单校验、全量测试、`integrity.json` 完整性封装、确定性 `.zip` 打包（SHA-256）并发布到 GitHub Pages，无需等待 Pi Studio 主程序发版。

## 官方精选插件

| 插件名称 | 插件 ID | 当前版本 | 快捷命令 | 模型工具数 | 核心定位 |
| --- | --- | --- | --- | --- | --- |
| **规范化开发流** | `studio.workflow` | `1.0.1` | `/workflow` | 8 | Dify 风格拖拽式研发流程编排、节点契约校验、人类拍板门禁物理隔离、跨会话轻量挂载（未挂载 0 Token / 已挂载 <= 180 Tokens）与 1-2-3 领导汇报视图及单页 HTML 导出。 |
| **任务看板** | `studio.task-board` | `2.1.8` | `/taskboard` | 7 | 跨工作区全局任务看板，支持分列独立滚动、多项目标签关联、进展时间线、归档恢复与 AI 日报/周报梳理。 |
| **知识库** | `studio.notes-library` | `1.7.14` | `/notes` | 4 | 本地优先 PARA 知识库工作台，内置 Typora 风格实时编辑器（支持 `90 Assets` 与 `![[...]]` 嵌入、导出 PDF/HTML、Mermaid/公式点击即改）、虚拟化目录树与事务型链接改写、PDF/Excel/CSV/Word/PPT/图片全格式内联编辑与 AI 检索写入。 |
| **Excalidraw** | `studio.excalidraw` | `2.2.0` | `/excalidraw` | 2 | 独立实时白板与架构绘图工作台，支持 7 类技术图（含原生时序图与多阶段零交叉流程）、防拖动正交路由、对话逐笔绘图、手动画布编辑与本地导出。 |
| **防止电脑休眠** | `studio.keep-awake` | `1.0.0` | `/keepawake` | 0 | 独立桌面防休眠：无限期 / 快捷时长 / 自定义时长 / 直到时刻，可让显示器照常熄灭或在闲置后拉起屏幕保护；拔电、拔扩展坞、低电量与锁屏自动收尾，MacBook 合盖运行带一次性授权与崩溃自恢复。 |

## 架构与安全边界

- **受控沙箱界面（`pi-ext://`）**：所有插件自定义交互界面均完全离线打包于各自 `extension/ui/` 目录，在 `iframe sandbox` 与严格零外链 CSP 下运行，仅通过 JSON RPC 与宿主交互，不注入主渲染进程 DOM。
- **私有数据隔离（零仓库侵入）**：插件运行态 SQLite 与附件保存在 Pi Studio 分配的私有目录（`~/.pi-studio/data/plugin-data/<plugin-id>/`），绝不向用户代码仓库或 `.git` 写入状态文件，不读取旧版 `~/.pi`。
- **人类拍板权物理隔离**：以 `studio.workflow` 为例，节点审批与驳回接口（`decideNode`）仅通过沙箱 UI 特权通道暴露，不注册为模型工具，避免模型自行跳过关键审批门禁。
- **确定性封装与一键回滚**：发布流水线为每个扩展生成逐文件 SHA-256 完整性清单（`integrity.json`）与确定性 ZIP 包，支持校验与回退。
- **宿主主题自适应**：所有插件 UI 复用 `src/shared/view-theme.mjs`，自动跟随 Pi Studio 亮/暗模式与强调色变量。

## 仓库目录结构

```text
pi-studio-plugins/
├── catalog.json                  # 官方插件目录元数据、预览图与媒体声明
├── registry.json                 # 本地调试用注册表（由 build-registry.mjs 生成）
├── packages/                     # 6 款官方插件发布包（清单、扩展运行时、离线 UI、内置技能、图标）
│   ├── workflow-studio/
│   ├── task-board/
│   ├── notes-library/
│   ├── excalidraw/
│   ├── ppt-studio/
│   └── keep-awake/
├── src/                          # 插件前端源码（含 workflow-studio React Flow UI 及共享主题/样式）
├── previews/                     # 插件市场 3D 封面与实机预览 WebP 资产（亮/暗双版本）
├── website/                      # 官方插件市场官网源码（明青主题、交互演示、离线 registry-data.js）
├── scripts/                      # 构建、封装与校验脚本（build-registry.mjs / build-workflow-ui.mjs / test-plugins.mjs）
├── tests/                        # 核心引擎与运行时自动测试（Node Test Runner）
└── site/                         # GitHub Pages 构建输出目录（忽略提交，由 CI 生成）
```

## 本地开发与验证

要求 Node.js `>= 22.0.0`（推荐使用 Node.js `24` 以原生启用 `node:sqlite`）。

```sh
# 1. 如修改了规范化开发流前端源码（src/workflow-studio-ui/），先重打离线前端产物
npm run build:workflow-ui

# 2. 封装 integrity.json、打包确定性 ZIP、生成 site/ 官网与本地 registry.json
npm run build

# 3. 校验全部插件清单、完整性签名并运行核心与运行时测试
npm test
```

### 在 Pi Studio 中预览本地插件源

1. 打开 Pi Studio **设置 -> 插件 -> 插件源 -> 添加来源**。
2. 选择 **本地目录** 指向本仓库的 `packages/`，或选择 **Registry JSON** 指向根目录的 `registry.json`。
3. 浏览官网效果时，可直接打开 [site/index.html](./site/index.html) 或 [website/index.html](./website/index.html)（均内置离线 `registry-data.js`，无需启动本地服务器）。
