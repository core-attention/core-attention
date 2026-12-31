# DSH 插件 UI 与设置/浮窗/调试调研记录

> 调研日期：2026-12-31  
> 参考：`https://github.com/bowenliang123/dsh-context`（本地临时副本 `/tmp/dsh-context-ref`，未纳入仓库）、本机 DSH 0.2.2-rc.5 安装包与文档、仓库提案 `core-attention-dsh-ui-and-update-channel-proposal.md`

## 1. 参考项目 dsh-context 的做法

### 1.1 客户端入口与构建

- `package.json` 声明：
  - `exports`: `.` → host 入口，`./client` → 客户端 bundle，`./locale/*.json`。
  - `dsh.bundle.patch: ./cordis.patch.yml`。
  - `dsh.client`: `{ "inject": ["@deepseek-ai/dsh-api-remotes", "@deepseek-ai/dsh-client-connection", "@deepseek-ai/dsh-client-locale", "@deepseek-ai/dsh-client-ui-conversation", "@deepseek-ai/dsh-client-ui-settings", "@deepseek-ai/dsh-client-ui-sidebar-right"], "platform": "web" }`。
  - `peerDependencies` 含 `react`、`react-dom`、`@deepseek-ai/dsh-client-ui-primitives`（均 optional）。
- 客户端 bundle 不是普通 ESM，而是 lazy-CJS factory，必须包裹为：
  ```js
  window.__ModuleLoader__.load({
    id: '<npm package name>',
    factory: (require) => { var module = { exports: {} }; var exports = module.exports; /* cjs body */ return module.exports; }
  });
  ```
  dsh-context 用 Bun 构建（`scripts/build.ts`），并用 `meta: () => ({ stylesheets: {...} })` 附带样式表。core-attention 当前只有 `tsc -b`，无 React/JSX/浏览器构建链，需要新增客户端构建步骤。

### 1.2 设置卡片接入（Plugins 页面）

- 参考项目在 `src/client/index.ts` 中：
  - `ctx.effect(() => ctx.locale.register(NS, DICTS), ...)` 注册文案。
  - `ctx.inject(['configForms'], raw => { ... })`：
    - `settings.attach(forms.get(NS))` 绑定 Host 配置表单；
    - `forms.whileServed([NS], () => c.slots.inject('plugins.bundle.config', () => c.slots.register({ name: 'plugins.bundle.config', key: NS, locale: NS, inject: cardFace }, props => h(PluginConfigCard, props))))`。
  - `settings.set(field, value)` 调 `scope.set(field, value)`；读 `scope.getSnapshot()` 的 `{status, value, writable}`。
- 设置卡片 UI（`components/settingsCard.tsx` + `styles/settings.css`）：
  - 分组标题 + 行式标签/选择器（`Menu`）+ 文本域；
  - 视觉完全使用 DSH token：`--dsw-alias-label-primary`、`--dsw-alias-bg-layer-1/2/3`、`--dsw-alias-bg-module-platform`、`--dsw-alias-border-l2`、`--dsw-alias-interactive-bg-hover`、`--dsw-alias-state-business-primary`、`--dsw-shadow-lv1/lv2`、`--ds-transition-duration`、`--ds-ease-in-out` 等；
  - 只读时展示 `settings.readOnly` 提示并禁用控件；
  - 字段即改即存（选择即时，文本失焦提交），无全局保存按钮。
- 参考项目设置项为 UI 偏好（默认入口、时间线粒度、提示词前后缀等），不涉及需要重启的核心业务配置。

### 1.3 后端路由与更新检查

- Host 侧通过 `ctx.connection.fetch.register({ path, methods: ['POST'], requestBody: 'buffered', fetch })` 注册精确 Fetch 路由（`src/host/connection.ts`、`postRoute.ts`），响应统一 `{ ok: true, value }` / `{ ok: false, error }`。
- 客户端用 `fetch(route, { method: 'POST', ... })`（`src/client/route.ts`），无自定义远程协议。
- 版本检查：`catalog.ts` 依次请求 `https://registry.npmjs.org/<pkg>/latest` 与 `https://registry.npmmirror.com/<pkg>/latest`，8s 超时，1h TTL，失败 fail-open；`versionRoute.ts` 比对当前版本并返回 `updateAvailable`；UI 用 `updatePill` 提示并可跳到插件页。

### 1.4 运行时浮层的真实位置

- 参考项目没有 composer dock 胶囊；`balanceCapsule` 是概览页里的余额胶囊（`overviewPanel.tsx`），不是会话运行态浮窗。
- 参考项目用 `conversation.input.overlay` 渲染 `/context` 居中弹层（`contextModal.tsx`），弹层通过 `createPortal` 挂到 `document.body`，并按 `measureDock` 避开 dock 区域。
- 本机 DSH 0.2.2 的 Conversation 槽位契约（`dsh-client-ui-conversation/lib/types/client/contract/slots.d.ts`）：
  - `conversation.composer.dock`: `{ kind: 'list'; scope: 'session' }`，位于 composer 卡片下方、dock 区域内（`InputBar.tsx` 中 `renderSlot('conversation.composer.dock', {})`，且仅 `variant === 'composer'` 时渲染）；slot 注释明确 "Ambient entries below the composer card; fixed overlays must portal to the document body"。
  - `conversation.input.activity`: `{ kind: 'single'; scope: 'session' }`，位于模型选择器与发送按钮之间的单个活动控件；可能被其他插件占用（single 会替换），不适合作为主入口。
  - `conversation.input.overlay`: list，session scope，用于浮在输入卡片内的控件。
- 结论：运行态状态胶囊优先挂 `conversation.composer.dock`（list，不覆盖别人）；点击展开的 popover 必须 `createPortal` 到 `document.body`，并处理视口翻转/安全边距/Esc 关闭/焦点归还。

## 2. 本机 DSH 的配置与插件页面事实

- `@deepseek-ai/dsh-client-ui-settings` 0.2.2：
  - 客户端通过 `ctx.configForms.get(entryId)` 读取/写入 Host 配置；`entryId` 是 Host 配置条目的 id（profile 里 cordis entry id），不是 npm 包名。
  - 快照字段：`status: 'loading'|'ready'|'unavailable'`、`value`、`base`、`user`、`revision`、`writable`。
  - 写入 API：`set(field, value)`、`unset(field)`、`mutate(ops, expectedRevision)`；`unset` 可恢复继承值。
  - `ctx.configForms.whileServed(namespaces, register)` 用于编辑其他插件拥有的命名空间。
  - Host 通过 `settings.describe` 投影可编辑配置；0.2.2 文档写明只投影 **volatile** Config 字段（普通字段被排除）。因此要进入 `configForms`，schema 字段需要 `.volatile()`（或同时提供 volatile 包装）。
- `@deepseek-ai/dsh-client-ui-plugin-manager` 0.2.2：
  - `plugins.bundle.config`（keyed，root scope，key = 组合包 npm 包名，如 `@core-attention/dsh`）：渲染在 Bundle 详情页描述与行列表之间，`view` 仅 `'page'`；`PackageDetail` 调用 `renderSlot('plugins.bundle.config', { view: 'page' }, { entryKey: pkg.name })`，**不传 `form`**。
  - `plugins.row.config`（keyed，key = `<包名>#<行 id>`）：给 bundle 内某一行一个"配置"入口并打开独立页面；`RowDetail` 调用 `renderSlot('plugins.row.config', { view: 'page', form }, { entryKey: key })`，**传入该行的 `form`**（`ConfigPageForm = { state: ConfigFormSnapshot, mutate }`）。页面已画标题、面包屑、行模块名、描述，条目负责 `view === 'summary'`（描述缺失时的简写）与 `view === 'page'`（表单正文，含自己的保存控件）。
  - `plugins.detail.section`（list）：在详情页自身内容之后添加区块，subject 可判断 bundle/row/item。
- 结论：core-attention 的配置属于行条目 `core-attention-compaction`，`plugins.row.config` 页面能直接拿到该行 form 并天然支持未来多行扩展，长期维护性优于 `plugins.bundle.config` 卡片；推荐 key `@core-attention/dsh#core-attention-compaction`。

### 2.1 DSH 插件更新能力

- `dsh-client-ui-plugin-manager` 0.2.2 对来自 npm registry 的第三方组合包在详情页提供"版本"区块：检查新版本、列出可安装版本、**更新**按钮（用户确认对话框）与"更新到"头部按钮；更新由 Host 插件管理器执行（`ctx.remote.pluginManager.updateBundle` 等）。
- 因此本插件不应自行下载/覆盖运行中的包；发现新版本后跳转插件详情页版本区块，由用户点击 DSH 原生"更新"并确认，符合"仅手动点击确认下载并更新"。
- core-attention 的 `cordis.patch.yml` 行 id 是 `core-attention-compaction`，npm 包名是 `@core-attention/dsh`。因此：
  - `plugins.bundle.config` 的 key 应为 `@core-attention/dsh`；
  - `configForms.get(...)` 的 namespace 很可能要传 `core-attention-compaction`（Host entry id）；实现时必须两种都探测并回退，避免因版本/命名差异导致设置只读。
- 参考项目 dsh-context 的 `cordis.patch.yml` 行 id 与包名同为 `dsh-context`，所以它直接使用 `NS = 'dsh-context'`，不能照抄到 core-attention。

## 3. core-attention 当前实现事实

- `packages/adapter-dsh/package.json`：`dsh` 仅含 `bundle.patch`，无 `dsh.client`、无 `./client` export、无 React/浏览器依赖。
- `src/config-schema.ts`：约 40 个扁平字段，无 `.description()`、无分组元数据、无 `.volatile()`；`CoreAttentionPlugin.Config = configSchema({ searchTopK })`。
- `src/engine.ts`：构造时 `resolveSettings(config, env)` 一次；`orchestrator.settings` 为 `readonly`；`windowSnapshot()` 已能返回 `total/cap/overBudget/tiers/transitions/declined/saturated/cache`。
- `packages/core/src/settings.ts`：
  - 预设只有 `fusion`（默认，`{}`）、`observe`（`observeOnly: true`）、`tight`（`window.work: 32768`），**没有**提案里的 `long` / `ultra` / `auto`。
  - **预设被显式配置覆盖的问题**：`resolveSettings` 合并顺序是 `PRESETS[preset]` → env → explicit config；`cordis.patch.yml` 显式写了 `window.*` 与 `observeOnly: false`，因此用户把 `preset` 改成 `tight` 或 `observe` 时，`window.work` 仍是 65536、`observeOnly` 仍是 false，预设实际不生效（测试 `settings.test.mjs` 也明确 `preset observe + observeOnly:false` 时 false）。规划中需要让 `cordis.patch.yml` 不再显式写这些字段、把 `PRESETS.fusion` 定义为 90K 完整 profile，并让 UI 切换预设时同步/清理窗口覆盖。
  - 当前默认 `fusion` 在 `cordis.patch.yml` 下：core 8192 + heavy 8192 + mid 8192 + light 0 + work 65536 = 90,112 tokens（≈90K）；`defaultPlan()` 是 8192 + 65536 + 32768 + 0 + 65536 = 172,032 tokens（≈172K），正好可作为 `long` 档位。
  - 默认 `ledger.path = ''`（内存记录，不写盘）；`cordis.patch.yml` 设 `ledger.enabled: true` 但未设 path，因此当前 DSH 默认不产生 JSONL 磁盘账本。
  - `storage.maxBytes/rotateKeep` 作为 ledger 的 fallback 轮转配置。
- `packages/runtime/src/ledger.ts` 已用 `JsonlStore` 实现有界轮转 JSONL（0700 目录 / 0600 文件、写入失败不拖垮 turn）；可直接复用做 debug 日志存储。
- 没有 `~/.core-attention/` 持久“知识库/向量缓存”实现（`coreMemory` 与 `LogIndex` 都由 session log 派生，向量缓存未落盘）。提案第 2 节 Phase 2 的“知识与磁盘治理卡片（各项目知识条数、向量缓存占用）”在当前代码中无数据来源，v1 只能做已存在的账本/debug 日志/存储轮转统计。

## 4. 对本次规划的直接影响

1. 全功能设置界面需要新增 `dsh.client` 客户端构建链（esbuild/tsdown/Bun 三选一）与 React 可选 peer。
2. 设置写入走 `configForms` + Host settings 文档；字段需要 volatile 兼容；核心压缩配置的即时生效需要明确策略（热更新 vs 保存后重载插件），不能默认承诺全部即时生效。
3. 运行态浮窗挂 `conversation.composer.dock`，popover portal 到 body；状态数据由新增 Host 路由读取当前活跃 session 的 `windowSnapshot()`。
4. Debug JSONL 作为独立于 ledger 的开关通道，默认关闭；默认路径放在 DSH 存储目录（`$DSH_HOME/storages/core-attention/debug.jsonl`），支持自定义路径与轮转。
5. 提案中的 `long/ultra/auto` 预设与“知识库”治理项是当前代码不存在的增量，需用户确认是否纳入本任务或延后。
