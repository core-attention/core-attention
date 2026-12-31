# 总体设计：DSH 设置中心、运行态浮窗与调试日志

> 本文件是父任务的共享设计：设置项规划、架构边界、API 约定与 `oil-ui-pro` 界面方案。子任务文档只补充各自实现细节。

## 1. 架构总览

```
@core-attention/dsh (host half, Node)
  ├─ config-schema.ts        配置 schema（分组描述、volatile 兼容、debug/update/ui）
  ├─ engine.ts               会话生命周期追踪、冻结/临时预设、session registry
  ├─ routes.ts (新)          POST /api/core-attention/* 精确 Fetch 路由
  └─ debug sink 接线         通过 @core-attention/runtime DebugLog 写入 JSONL
        │
        ├─ @core-attention/core        设置解析（debug/update/ui 默认值与环境变量）
        ├─ @core-attention/runtime     DebugLog / Ledger / Orchestrator 事件
        └─ @core-attention/retriever-hybrid  Embedding 探活可复用其请求构造/错误处理

@core-attention/dsh (client half, Browser bundle)
  ├─ settings 卡片    plugins.bundle.config（key @core-attention/dsh）
  ├─ 运行态胶囊       conversation.composer.dock（list, session）+ portal popover
  ├─ 数据来源         configForms（配置读写）+ Host Fetch 路由（探活/更新/状态/日志）
  └─ 样式             复用 DSH --dsw-* tokens；不引入新的 UI 框架或图标库
```

边界规则：

- `@core-attention/core` / `@core-attention/runtime` 不增加 React、DOM、DSH client 依赖；debug 记录器使用 Node 内置模块。
- 客户端只通过 `configForms` 和 `/api/core-attention/*` 与 Host 交互，不直接读写文件或环境变量。
- 所有网络探活/版本查询在 Host 端执行，带超时与 fail-open；客户端只展示结果。
- 不使用 `dsh-client-ui-primitives` 运行时值也能完成 v1（原生语义控件 + DSH token 样式），避免跨 DSH 版本组件 API 变化；若宿主提供 primitives 且版本匹配可作为增强，但不作为硬依赖。

## 2. 设置项规划（v1 完整清单）

### 2.1 基础与预设

| 配置键 | 含义 | 默认 | 控件 |
| --- | --- | --- | --- |
| `preset` | 窗口预算档位：`tight` / `fusion` / `long` / `ultra`（完整窗口 profile） | `fusion` | 4 张预设卡片；显示总上限、各层分配与适用场景 |
| `observeOnly` | 只观察模式：记录窗口与决策，不压缩/卸载/不注入召回（`preset: observe` 兼容映射到此） | `false` | 独立开关（不再与预算档位混在一起） |
| `auto` | 自动压力压缩总开关 | `true` | 开关 |
| `localFold` | 本地抽取式折叠（零 LLM 消耗） | `true` | 开关 |
| `sessionScope` | 生效范围：`all` 全部会话 / `subagent` 仅子代理 | `all` | 单选 |
| `disabledWorkspaces` | 禁用的工作区路径列表 | `[]` | 标签/多行输入，校验绝对路径 |

#### 预设是什么

预设是 **Core Attention 的窗口预算档位**（profile）：决定模型上下文里给 Core Memory / HEAVY / MID / LIGHT / Work 各留多少 token，以及由此得到的总上限与压缩触发点。它不是压缩算法，也不改变召回/卸载逻辑；`observe` 是运行模式而非预算等级，因此从档位选择中拆出来作为 `observeOnly` 开关。

| 档位 | 总上限 | Core | HEAVY | MID | LIGHT | Work | 适用场景 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `tight` 紧凑 | 45,056（≈45K） | 4,096（4K） | 4,096（4K） | 4,096（4K） | 0 | 32,768（32K） | 小模型/短上下文，希望压缩更早触发、成本更低 |
| `fusion` 标准（默认） | 90,112（≈90K） | 8,192（8K） | 8,192（8K） | 8,192（8K） | 0 | 65,536（64K） | 当前 DSH 默认体验；普通长会话 |
| `long` 长窗口 | 172,032（≈172K） | 16,384（16K） | 32,768（32K） | 16,384（16K） | 0 | 106,496（104K） | 128K+ 上下文模型，核心约束更多、逐字工作区更长 |
| `ultra` 超长 | 245,760（≈245K） | 32,768（32K） | 32,768（32K） | 16,384（16K） | 0 | 163,840（160K） | 1M 级上下文模型，长时间会话、更少压缩 |

预算原则：
- **Core Memory 随档位 4K → 8K → 16K → 32K 递增**：Core 是常驻高价值约束块，模型窗口越大能容纳的长期约束越多；但 Core 每次请求都要付费，因此最高封顶 32K（不随窗口无限放大）。
- **HEAVY / MID 保持克制**：摘要层是 lossy 的，增大到 64K 收益递减；long 用 HEAVY 32K + MID 16K，ultra 同样 HEAVY 32K + MID 16K，把更多预算让给逐字 Work 区，减少摘要合成成本并保住前缀 KV 缓存。
- **Work 逐字区占大头**：tight 32K、fusion 64K、long 104K、ultra 160K，保证当前任务原文尽量不被压缩。

- `observeOnly`（只观察）：不压缩、不卸载、不注入召回，只记录窗口/决策，适合调试、对比或评估；旧的 `preset: observe` 保留兼容并等价于 `observeOnly: true`。
- `auto`（按模型窗口自适应）暂缓：需要可靠的宿主模型窗口信息，v1 不实现，避免给出不可预测的预算。
- **修复现有预设被覆盖的问题**：当前 `resolveSettings` 优先级为 explicit config > env > preset > default，而 `cordis.patch.yml` 显式写了 `window.*` 与 `observeOnly: false`，导致用户在设置里切 `tight`/`observe` 实际不生效。修复方案：
  - `cordis.patch.yml` 不再显式设置 `window.*` 与 `observeOnly`，只保留 `preset: fusion` 等非窗口字段；
  - `PRESETS.fusion` 定义为上表 90K 完整 profile，`tight` / `long` / `ultra` 同样为完整 profile；
  - 用户若在 profile/设置中手动覆盖了单个窗口字段，仍按显式优先（高级用户可见"自定义窗口"标记，并提供"恢复预设值"操作清除覆盖/写回档位值）；
  - 设置页切换预设时，用 `form.mutate` 同时写 `preset` 并清理该档位拥有的字段覆盖（或写回档位值），确保 UI 显示与生效值一致。

### 2.2 工作窗口与预算

| 配置键 | 含义 | 默认（patch 生效值） | 控件 |
| --- | --- | --- | --- |
| `window.coreMemory` | Core Memory 预算 | 8192 | 数字（tokens） |
| `window.heavy` | HEAVY 层预算 | 8192 | 数字 |
| `window.mid` | MID 层预算 | 8192 | 数字 |
| `window.light` | LIGHT 层预算（0 禁用） | 0 | 数字 |
| `window.work` | 逐字 work 预算 | 65536 | 数字 |
| 计算值 | 总上限 = 五项之和；堆叠条实时预览 | 90112 | 只读进度条 |
| `triggerRatio` | 触发比例 | 1 | 数字（>0） |
| `maxTransitionsPerCall` | 单次调用最多迁移次数 | 4 | 数字（整数 ≥0） |
| `maxTransitionsPerTurn` | 单轮最多迁移次数 | 6 | 数字 |
| `growthFloorTokens` | 迟滞增长阈值 | 8192 | 数字 |
| `minStepsBetweenTransitions` | 迁移最小间隔 step | 2 | 数字 |
| `minShrinkRatio` | 最小收缩比例 | 0.1 | 数字（0–1） |
| `minViableShadowTokens` | 可降级最小 token | 700 | 数字 |
| `mergeFloorTokens` | 合并最小 token | 12000 | 数字 |
| `allowHeavySelfMerge` | 允许 HEAVY 自合并 | `false` | 开关 |
| `lightLogFraction` | LIGHT 本地折叠日志占比阈值 | 0.5 | 专家项（折叠） |
| `lightLocalCapTokens` | 本地折叠上限 | 8192 | 专家项 |
| `localShrinkRatio` | 本地折叠收缩比 | 0.85 | 专家项 |
| `guards.minPrefixTokens` | 前缀硬保护 token | 0 | 护栏 |
| `guards.retainTailTokens` | 尾部保留 token | 8192 | 护栏 |
| `guards.stopLineTokens` | 停止线 token | 131072 | 护栏 |
| `guards.protectReasoningPrefix` | 保护签名/加密推理前缀 | `true` | 开关 |

### 2.3 卸载（Offload）

| 配置键 | 含义 | 默认 | 控件 |
| --- | --- | --- | --- |
| `offload.enabled` | 入站超大工具输出卸载 | `true`（patch） | 开关 |
| `offload.thresholdTokens` | 触发阈值 | 12000 | 数字 |
| `offload.errorThresholdTokens` | 错误输出阈值 | 8000 | 数字 |
| `offload.hardCharLimit` | 硬字符上限 | 200000 | 数字 |

### 2.4 混合召回与 Embedding

| 配置键 | 含义 | 默认 | 控件 |
| --- | --- | --- | --- |
| `recall.enabled` | 开启历史召回工具/注入 | `true` | 开关 |
| `recall.topK` | 检索返回条数 | 8 | 数字 |
| `recall.injectTopK` | 自动注入条数 | 3 | 数字 |
| `recall.maxBlockTokens` | 注入块最大 token | 1024 | 数字 |
| `recall.salienceWeight` | 显著度权重（可选） | 未设置 | 专家项，留空=默认 |
| `recall.halfLifeSeqs` | 时间衰减半衰期（可选） | 未设置 | 专家项 |
| `recall.embedding.enabled` | 启用混合向量召回 | `false` | 开关 |
| `recall.embedding.baseURL` | OpenAI 兼容 `/v1` 地址 | `''` | 文本 + 模板 |
| `recall.embedding.model` | 模型名 | `''` | 文本 + 模板 |
| `recall.embedding.apiKeyEnv` | 密钥环境变量名 | `''` | 文本（优先推荐） |
| `recall.embedding.apiKey` | 内联密钥 | `''` | 密码输入（secret，只写不回显） |
| `recall.embedding.dimensions` | 向量维度，0=模型默认 | 0 | 数字 |
| `recall.embedding.timeoutMs` | 请求超时 | 5000 | 数字 |
| `recall.embedding.vectorWeight` | 向量腿权重（0–1） | 0.6 | 滑块/数字 |
| `recall.embedding.rrfK` | RRF 平滑常数 | 60 | 数字 |
| `searchTopK` | 兼容旧配置的检索条数 | 未设置 | 保留隐藏/兼容 |

快捷模板：
- oMLX：`http://127.0.0.1:8000/v1` + `Qwen3-Embedding-0.6B-MLX-4bit-DWQ`（README 推荐；提案提到的 4B 可另设模板项，具体值实现时确认）
- Ollama：`http://127.0.0.1:11434/v1` + `bge-m3`
- OpenAI 兼容云端：空 baseURL/model + `apiKeyEnv: OPENAI_API_KEY`、`dimensions: 1024`（用户填写）

### 2.5 审计、存储与调试

| 配置键 | 含义 | 默认 | 控件 |
| --- | --- | --- | --- |
| `ledger.enabled` | 审计账本开关 | `true` | 开关 |
| `ledger.path` | 账本 JSONL 路径；空=仅内存 | `''` | 文本 + 默认路径按钮 |
| `ledger.maxBytes` | 轮转阈值 | 0（回退 storage） | 数字 |
| `ledger.rotateKeep` | 保留轮转数 | 0（回退 storage 3） | 数字 |
| `storage.maxBytes` | 存储/账本最大字节 | 16777216 | 数字 |
| `storage.rotateKeep` | 轮转保留份数 | 3 | 数字 |
| **`debug.enabled`** | Debug JSONL 总开关 | `false` | 开关 |
| **`debug.level`** | `summary` / `verbose` | `summary` | 分段 |
| **`debug.events`** | 记录类别：`window`,`decision`,`transition`,`offload`,`recall`,`embedding`,`tools`,`errors`,`config` | 全选 | 多选 chips（专家项可折叠） |
| **`debug.includeContent`** | 记录截断正文摘要（隐私提示） | `false` | 开关 + 警示 |
| **`debug.maxPreviewChars`** | 摘要最大字符 | 200 | 数字（0–2000） |
| **`debug.path`** | 输出路径；空=DSH 默认路径 | `''` | 文本；显示解析后的路径 |
| **`debug.maxBytes`** | debug 文件轮转阈值 | 8388608 | 数字 |
| **`debug.rotateKeep`** | debug 轮转保留份数 | 2 | 数字 |

Debug 默认路径：`$DSH_HOME/storages/core-attention/debug.jsonl`（`DSH_HOME` 未设时为 `~/.dsh/storages/core-attention/debug.jsonl`）。路径目录 0700、文件 0600（沿用 `JsonlStore`）。

DB 记录规范（`v: 1`）：
- 公共字段：`{ v: 1, ts, kind, sessionId? }`。
- `kind`: `config`（启动/变更时脱敏配置摘要）、`window`（每 step 统计）、`decision`（decline/observe/commit/failed 及 reason）、`transition`（op/to/span/fromTokens/shadowedTokens）、`offload`（seq/tokens/previewChars/reason）、`recall`（query 长度/hash、topK、hits、注入结果、retriever mode）、`embedding`（model、inputs、dimensions、latencyMs、ok、errorCode）、`tool`（name、seq、isError，不记参数正文除非 includeContent）、`error`（scope、message、stack 截断）、`session`（start/idle/disposed/freeze/preset override）。
- `summary`：生命周期、config、window、decision、transition、offload、recall/embedding 结果摘要、error。
- `verbose`：额外记录候选 span、护栏判定（prefix/retainedTail/reason）、节点分类明细（seq/kind/tokens，不含正文）、recall 命中 seq/score、embedding 批次与耗时、工具调用结果状态。
- `includeContent=false` 时绝不写任何消息正文/工具参数/输出文本；为 true 时仅写截断到 `maxPreviewChars` 的 `contentPreview`，且先过脱敏（apiKey/apiKeyEnv 值、`Bearer ...`、`sk-...`、常见 token 模式）。
- 写入失败：禁用 sink 并告警一次，不抛异常、不影响 turn；`enabled=false` 时零文件 I/O。

### 2.6 更新与发布通道

| 配置键 | 含义 | 默认 | 控件 |
| --- | --- | --- | --- |
| **`update.channel`** | `latest` 稳定版 / `beta` 预览版 | `latest` | 分段 |
| **`update.autoCheck`** | 每日一次低频后台检查（带随机延迟、24h 缓存） | `true` | 开关 |
| **`update.registry`** | npm registry 地址；空=官方源 | `''` | 专家项 |

UI 展示当前版本、通道、最近检查结果（含"上次检查于 …"）、`检查更新` 按钮、发现新版本通知、Release 链接。发现新版本只提示；用户点击 `查看更新 / 去更新` 后跳转 DSH 插件页的版本区块与更新确认流程（由 DSH 插件管理器执行下载与更新，确认对话框展示当前/目标版本与来源），不在后台自动下载或替换运行中的插件。

### 2.7 UI 偏好

| 配置键 | 含义 | 默认 | 控件 |
| --- | --- | --- | --- |
| **`ui.showStatusPill`** | 会话输入区显示运行态胶囊 | `true` | 开关（设置页 + 浮层菜单） |
| **`ui.settingsMode`** | 设置页复杂度：`simple` 简单模式 / `advanced` 高级模式 | `simple` | 页面顶部模式切换；即时保存，只影响界面可见性 |

### 2.8 设置页信息架构：Tab + 简单/高级模式

为降低平铺约 40 个字段带来的压力，设置页采用两层信息架构（详见 §3.1 与 §4.5）：

- **三个功能 Tab**：`基础设置`（预设/窗口/运行模式/工作区/更新通道）、`召回增强`（历史召回与 Embedding）、`审计与调试`（账本/存储/Debug）。
- **简单模式（默认）**：每个 Tab 只显示普通用户需要判断的字段（预设卡片、窗口预览、自动压缩/本地折叠/只观察、Embedding 开关/模板/URL/模型/密钥环境变量/测试连接、账本开关、Debug 开关/级别/状态操作、更新通道）。
- **高级模式**：显示全部字段（窗口数值、收敛参数、卸载/护栏、sessionScope/禁用工作区、Embedding 维度/超时/权重/RRF/显著度、Debug 事件类别/内容摘要/路径/轮转、ledger/storage 完整参数等）。实现上用同一套组件的可见性切换（CSS/条件渲染），不只是隐藏入口；切换不丢当前草稿。

## 3. DSH 集成与兼容设计

### 3.1 配置页面与持久化

- **承载方式：行级配置页 `plugins.row.config`**，key 为 `@core-attention/dsh#core-attention-compaction`（bundle 包名 + `cordis.patch.yml` 行 id）。
  - DSH 会在插件详情的该行提供"配置"入口，打开独立页面（带返回面包屑、行标题/描述/模块名），并把该行配置条目的 `form`（`{ state: ConfigFormSnapshot, mutate }`）作为 owner props 传入；页面负责草稿、校验与保存控件。
  - 选择行配置页而不是 `plugins.bundle.config` 卡片的原因：配置属于行条目 `core-attention-compaction`；行配置页直接拿到该行的 `form`（bundle 页在 DSH 0.2.2 不传单一 form）；独立页面更容纳完整分组表单、未来多行/多实例扩展，长期维护性更好。若宿主版本不提供 `plugins.row.config`，回退到 `configForms.get('core-attention-compaction')` 自绘卡片/只读降级。
  - 设置页客户端优先使用 `props.form`（`state` + `mutate`）读取/提交；`form` 缺失时用 `ctx.configForms.get(entryId)`（探测 `core-attention-compaction` → `@core-attention/dsh`）；都不可用时只读并展示 Host 路由返回的有效配置。
- 配置 schema 字段补 `.description()` 与默认值；为支持 `configForms` 投影，将可编辑字段包为 volatile（`volatileField` 辅助，兼容不支持 `.volatile()` 的 schemastery 版本）。Host 侧 `resolveSettings` 前递归解包 `.get()` 值。
- 写入语义：控件变更即时提交（`mutate` 或 `form.set`），文本/数字在 blur 或 Enter 时提交；写失败保留草稿并展示字段级错误，再按最新 Host 快照提示。
- **热重载策略（默认尽量热生效）**：
  - Host 侧 `engine` 监听 `loader/volatile-update`（以及配置保存后触发的更新事件），重新解析配置并调用 `orchestrator.reconfigure(newSettings)`，同时重建 retriever factory / DebugLog sink 状态；
  - `reconfigure` 覆盖：`plan`/`guards`/`offload`/`sessionScope`/`disabledWorkspaces`/`observeOnly`/`auto`/`localFold`/`recall`（含 embedding retriever 重建）/`ledger`/`storage`/`debug`/`update`/`ui`；已存在的 SessionWindow 更新 plan 引用并保留统计数据；切换预设时按新档位更新所有会话的有效 plan；
  - 若某些字段在当前宿主版本或运行上下文中无法热应用（如服务注入级变更、配置编辑器要求重启、volatile 引用不可用），Host 返回/记录 `requiresReload` 字段列表，设置页在保存后显示明确提示："以下设置需完整重载插件后生效：…（原因/操作）"，绝不静默假装已生效；
  - `debug.*` / `update.*` / `ui.*` 始终即时读取，保证开关立即生效。
- 原生表单增强：`config-schema.ts` 为字段加描述；`locale/zh.json`、`locale/en.json` 保持 meta；客户端 UI 自带完整中英文字典（`locale` 注册命名空间 `core-attention`）。

### 3.2 客户端构建与接入

- `package.json` 新增：
  - `"exports": { "./client": { "default": "./dist/client.js" } }`（或 `lib/client.js`，与 host 构建输出统一）；
  - `"dsh": { "bundle": { "patch": "./cordis.patch.yml" }, "client": { "inject": [...], "platform": "web" } }`；
  - optional peerDependencies: `react`, `react-dom`（版本范围与 DSH 宿主匹配，如 `^18.3.1 || ^19.3.1`）。
- 构建：`scripts/build-client.mjs` 使用 esbuild（devDependency）将 `src/client/index.tsx` 打包为浏览器 CJS，external `react`、`react/jsx-runtime`，包裹为 `window.__ModuleLoader__.load({ id: '@core-attention/dsh', factory })`，输出 `dist/client.js`；`build` 脚本 = `tsc -b && node scripts/build-client.mjs`。CSS 用 TS 字符串注入 `<style data-core-attention>`，不引入 CSS 打包链。
- 客户端 `apply(ctx)`：
  - `ctx.effect(() => ctx.locale.register('core-attention', DICTS), ...)`
  - `ctx.slots.inject('plugins.row.config', () => ctx.slots.register({ name: 'plugins.row.config', key: '@core-attention/dsh#core-attention-compaction', locale: 'core-attention' }, props => h(SettingsPage, props)))`；页面接收 `view`（`'page'`/`'summary'`）与 `form`（`ConfigPageForm`），`view === 'summary'` 可返回一行简介，`view === 'page'` 渲染完整设置页。同时在 `ctx.inject(['configForms'], ...)` 中绑定兜底表单供无 `props.form` 的环境使用。
  - `ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({ name: 'conversation.composer.dock', id: 'core-attention-status', order: 10, locale: 'core-attention' }, ...))`。
  - 使用 `entrySeated`/重复注册保护（参考 dsh-context），避免 HMR 重挂时重复。
- 宿主路由：`ctx.get('connection')` 上 `connection.fetch.register({ path, methods: ['POST'], requestBody: 'buffered', fetch })`；`connection` 缺失时记录 warn 并跳过，插件其余功能正常。客户端 side 先 `fetch` 路由，遇到 404/网络错误则显示不可用状态。

### 3.3 Host API 契约（前缀 `/api/core-attention`）

所有路由 POST JSON，响应 `{ ok: true, value }` 或 `{ ok: false, error: { code, message } }`；超时 8–10s；不返回任何密钥。

1. `POST /session-status` body `{ sessionId: string }`
   - 返回 `{ sessionId, asOf, total, cap, overBudget, tiers, transitions, declined, saturated, cache, frozen, overridePreset, coreMemory?: string, effectivePreset }`。
   - `sessionId` 不存在/已销毁时返回 `{ ok: true, value: { sessionId, available: false } }` 或明确错误码；不抛 500。
   - `coreMemory` 截断（如前 600 字符）只读预览，不返回其他正文。
2. `POST /session-control` body `{ sessionId, action: 'freeze'|'unfreeze'|'set-preset'|'clear-preset', preset? }`
   - 返回 `{ sessionId, frozen, overridePreset }`。`preset` 仅接受现有有效预设名。
   - Freeze 后该会话的 `handlePressure`/`compactIfNeeded` 直接 return null（不压缩、不卸载、不注入召回）；`observeStep` 可继续记录（只读）。状态保存在 Host 内存，重启后清空；`session/disposed` 时清理。
   - 临时预设：该会话使用覆盖 plan，不影响其他会话和持久化配置；通过 orchestrator 的 per-session override 实现（必要时重建该会话的 SessionWindow 但保留早期统计/或明确重置）。
3. `POST /embedding/test` body `{ baseURL?, model?, apiKey?, apiKeyEnv?, dimensions?, timeoutMs? }`（草稿值；缺省回退已保存配置）
   - 返回 `{ ok, latencyMs?, dimension?, model?, error?: { code, message } }`；`code` 示例：`invalid-url`、`timeout`、`connection-failed`、`unauthorized`、`model-not-found`、`http-error`、`malformed-response`。
   - 使用 `POST {baseURL}/embeddings`，`input: ['ping']`，`dimensions` 仅 >0 时携带；超时取 min(timeoutMs 或 5000, 10000)；错误信息中不得包含 apiKey 或 Authorization 头。
4. `POST /update/check` body `{ channel?, registry? }`（缺省读取当前配置）
   - 返回 `{ currentVersion, channel, latestVersion, updateAvailable, checkedAt, releaseUrl?, error? }`。
   - 请求 `{registry || 'https://registry.npmjs.org'}/@core-attention%2Fdsh`，读取 `dist-tags[channel]`；带 Accept JSON、8s 超时、内存缓存（成功 24h / 失败短退避）；离线返回 `error` 而非抛错。
   - 默认开启每日低频后台检查（`update.autoCheck: true`）：启动后延迟随机时间检查一次，之后每 24h 检查，失败静默；仅写入内存/可选缓存供设置页读取，绝不由后端执行下载或更新。
   - 更新动作：设置页展示新版本与"查看更新 / 去更新"按钮，跳转 DSH 插件页的版本区块，由用户点击 DSH 原生"更新"并在其确认对话框确认下载和更新；本插件不直接调用安装/覆盖运行中插件。
   - `currentVersion` 从包 `package.json` 读取（构建产物相对路径）。
5. `POST /storage/stats` body `{}`
   - 返回 `{ ledger: { path, resolvedPath, exists, bytes, maxBytes, rotateKeep }, debug: { path, resolvedPath, exists, bytes, lines?, maxBytes, rotateKeep }, storage: { maxBytes, rotateKeep } }`；文件不存在返回 `exists: false`。
6. `POST /debug/tail` body `{ lines?: number }`（1–200，默认 50）
   - 返回 `{ path, bytes, lines: string[] }`（每行原样 JSON 文本或解析后对象；建议按行字符串返回以保留容错）；文件不存在返回空数组。
7. `POST /debug/clear` body `{}`（UI 需二次确认）
   - 将当前 debug 文件截断/轮转为空（保留轮转文件或按 `JsonlStore` 语义清理）；返回 `{ cleared: true, path }`；文件不存在时幂等成功。
8. `POST /status` body `{}`
   - 返回 `{ version, effectiveSettings: secret-free summary, warnings, resolvedPaths, ui }`，供设置卡只读/概览和诊断使用。

### 3.4 会话追踪

- 当前 engine 只能从 agent hooks 拿到 session 对象；新增 `_sessions: Map<string, DshSession>`：
  - 在 `agent/pre-step`、`agent/status`、`compactIfNeeded`、`summarize`、`windowSnapshot` 调用时记录 `session.id → session`（弱引用或显式清理）；
  - `session/disposed` 时删除并清理 frozen/override/status 缓存。
- `session-status` 路由从该 Map 取 session，构造 `HarnessHostPort` 调 `windowSnapshot`；不等待模型 turn，不修改 surface。
- `windowSnapshot` 返回的 `tiers` 键是实际节点 kind/tier（`system`、`work`、`LIGHT`、`MID`、`HEAVY` 等）；UI 聚合为配置层（Core/HEAVY/MID/LIGHT/Work）时需明确映射，未知 kind 归入 "其他"。

## 4. UI 设计方案（oil-ui-pro）

### 4.1 意图与阶段

- **意图**：存量项目 / **加新功能**（新增设置界面与运行时浮窗），不是优化现有 UI 或重设计。
- **视觉沿用**：宿主 DSH Web/Desktop 的既有视觉系统（设置页/插件页/输入区）与 `--dsw-*` token；不自创字体、主色、控件库。core-attention 当前没有自有 UI 规范文件，实施时以 DSH 宿主实际界面为基线。
- **阶段**：已产出可交互 HTML 效果图（`12-31-dsh-settings-ui/prototype/index.html`）供用户确认；确认后按 oil-ui-pro 轻路径后半段：实现 → shoot 截图/lint → 一轮独立视觉评审 + 一轮轻量 UX 走查 → 交付。

### 4.2 产品习惯（从 DSH 读出）

- **对象**：插件配置条目（Core Attention 插件行 `core-attention-compaction`）、会话（Session）、日志/存储文件；不引入新的顶层导航对象。
- **动作**：保存/应用（配置即改即存）、测试连接、检查更新、暂停压缩/恢复、展开/收起。
- **出发方向**：从插件详情页该行的"配置"入口进入设置页（对象 → 配置）；会话中从输入区状态胶囊出发（原地感知 → 控制）。
- **节奏**：配置即时提交、局部反馈；探活/检查更新是短后台动作；Freeze 即时生效可逆。
- **承载**：设置使用 DSH 行级配置页（`plugins.row.config`，独立页面，带行的标题/面包屑与表单保存控件）；运行态详情用轻量 popover（不新开页面）；确认性/破坏性动作（清空日志、更新确认）留在卡片/宿主确认框内原地确认。
- **反馈**：字段原位保存状态/错误，不弹全局 toast；探活/更新结果留在按钮旁；胶囊数值与状态原位更新。

### 4.3 六行方向（轻路径第 1 步）

1. **用户与任务**：DSH Web/Desktop 用户在插件行配置页配置 Core Attention 的窗口、召回、审计与调试，或在长会话/敏感会话中打开输入区状态胶囊查看用量并暂停压缩。主视口为桌面端 DSH 设置/会话窗口（约 1280×800），窄屏（≤600px）可用。
2. **主角与主动作**：设置页以"分组设置页"为主角，主动作是直接修改并保存字段（行配置页，底部/顶部保存动作或即改即存，按 DSH 行配置页约定）；运行态胶囊以"当前用量 / 上限 · 缓存命中率"为主角，主动作是点击展开浮层并执行 Freeze/恢复；其余动作降级为次级文字按钮或折叠区。
3. **基线与偏离**：沿用 DSH 行配置页的标题/面包屑/分组表单/行式标签 + 右侧控件，页面随宿主内容列（不强制固定宽度，阅读型内容限制行长）；沿用输入区 dock 的单行 ambient 区域。偏离：把约 40 个扁平字段重组为「基础设置 / 召回增强 / 审计与调试」三个 Tab，并用「简单模式（默认）/ 高级模式」控制字段可见性；预设档位用 4 张带总上限的卡片解释清楚；胶囊只显示 2 个核心数值 + 一条迷你堆叠条，详情进弹出层，不常驻大卡片。
4. **方向**：一句话——"与 DSH 同源、安静克制的设置与运行态面板：用分组表单和清晰档位建立信任，用一枚轻量状态胶囊把压缩控制权留在会话里。"
5. **字体、色彩、主视觉**：字体完全继承 DSH 宿主（系统字体栈、现有字号/行高）；颜色只使用 `--dsw-alias-label-primary/secondary/tertiary`、`--dsw-alias-bg-layer-1/2/3`、`--dsw-alias-border-l2/l3/l4`、`--dsw-alias-state-business-primary`、`--dsw-alias-interactive-bg-hover` 等宿主 token（暗色/亮色自动跟随）；唯一强调色用于主操作、选中态与窗口条主段；告警/超预算用宿主告警色并配文字/图标，不单靠颜色。主视觉是纯 CSS 的"窗口堆叠条"（Core Memory / HEAVY / MID / LIGHT / Work）与胶囊里的迷你堆叠条；图标只用少量内联 SVG（与 DSH 图标线宽一致），不引入新图标库。数字使用 `font-variant-numeric: tabular-nums`。
6. **动效与状态**：按钮/开关按下 100ms 内反馈；浮层展开/收起、debug 设置面板展开 120–180ms ease-out（尊重 `prefers-reduced-motion`）；保存成功在字段旁 1–2 秒淡出，不弹窗；首次进入设置页用与最终布局一致的骨架占位；加载中禁用控件，只读（不可写/namespace 不可用）展示原因并保留数值，字段校验错误显示在字段下方并在提交失败时聚焦首个错误；探活三态（空闲/测试中/结果或错误）留在按钮与结果行；胶囊加载时保留上次值，失败显示可重试的小图标/文字，不闪烁；超预算仅静态警示（不脉冲），Freeze 显示暂停标识。

### 4.4 方案卡（改流程与加新功能）

| 字段 | 设置界面 | 运行态浮窗 |
| --- | --- | --- |
| 立场 | 专用：给 Core Attention 一个完整的行配置页面 | 顺手：在会话输入区原地查看与控制 |
| 入口 | DSH 插件 → Core Attention 插件页 → `core-attention-compaction` 行的"配置"入口，进入行配置页 | 会话 composer 下方 dock 区；点击胶囊展开浮层 |
| 步骤 | 打开行配置页 → 按分组改字段（保存/即改即存）→ 测试连接/检查更新/查看 debug 状态 | 看到胶囊 → 点击展开 → 看分层/缓存/统计 → 点 Freeze 或切临时预设 → 点击外部/Esc 关闭 |
| 修了什么 | 做决定的地方没有信息（字段无分组/说明/校验）+ 系统知道的事让用户重复做（连接测试/版本查询） | 状态看不见（会话内看不到压缩状态）+ 功能长在用户不会去找的地方（设置页离会话太远） |
| 拿到什么 | 一份可持久化、可回读、有说明与校验的完整配置；连接/版本/日志状态可验证 | 当前会话的实时用量、缓存、压缩统计与 Core Memory 预览；可立即 Freeze/恢复或临时换预设 |
| 值得 | "现在不用再翻 40 个 YAML 字段猜含义，也不用改配置文件重启啦" | "现在不用切去别处查状态，看到超预算就能当场暂停" |
| 出错时 | 写失败保留草稿并显示字段错误/只读原因；探活/更新失败显示原因和重试，不丢输入 | 请求失败保留上一次数值并就地重试；Freeze 失败回滚开关状态；session 不存在时胶囊显示不可用而非报错 |
| 赌注 | 用户愿意在行配置页一次配置好；DSH 的行配置 `form`/settings 文档可用 | 用户会看输入区状态；长会话/敏感会话有临时暂停需求 |
| 放弃什么 | 不覆盖 headless CLI 的交互式配置（仍有 env/配置文件）；不做多用户/团队配置 | 不做跨会话全局仪表盘；不展示历史曲线 |

### 4.5 设置界面结构

```
[DSH 插件页 → core-attention-compaction 行 → 配置（plugins.row.config 独立页面）]
┌─────────────────────────────────────────────────────────────┐
│ ← 返回 Core Attention        Core Attention · core-attention-compaction │
│ 状态条：运行中 · 窗口上限 90K · 当前预设 fusion · 版本 0.1.2   │  ← 只读概览
├─────────────────────────────────────────────────────────────┤
│ [基础设置] [召回增强] [审计与调试]        模式: (简单 ✓ | 高级) │  ← Tab + 模式切换
├─────────────────────────────────────────────────────────────┤
│ Tab 1 基础设置（简单模式只显示下列标 ★ 的项）                 │
│   ★ [ tight 45K ] [ fusion 90K ✓ ] [ long 172K ] [ ultra 245K ] │  4 档卡片（Core 4/8/16/32K）
│   ★ 窗口堆叠条预览（Core/HEAVY/MID/LIGHT/Work + 总上限）      │
│   ★ [开关] 自动压缩 / 本地折叠 / 只观察模式                   │
│   ○ 窗口预算数值 5 项（Core/HEAVY/MID/LIGHT/Work）            │  ← 仅高级
│   ○ 生效范围（全部/仅子代理）、禁用工作区标签                 │  ← 仅高级
│   ○ 收敛参数 / 本地折叠参数 / 卸载与安全护栏                  │  ← 仅高级
│   ★ 更新通道（折叠：当前 0.1.2 · latest · 每日检查已开启）     │
├─────────────────────────────────────────────────────────────┤
│ Tab 2 召回增强（★ 简单可见，○ 仅高级）                        │
│   ★ [开关] 历史召回                                           │
│   ○ topK / injectTopK / maxBlockTokens                       │
│   ★ [开关] Embedding + 模板 [oMLX | Ollama | OpenAI 兼容]     │
│   ★ baseURL / model / apiKeyEnv / apiKey(密码)               │
│   ★ [测试连接] → 延迟 · 维度 / 错误原因                       │
│   ○ dimensions / timeoutMs / vectorWeight / rrfK / 显著度项   │
├─────────────────────────────────────────────────────────────┤
│ Tab 3 审计与调试（★ 简单可见，○ 仅高级）                      │
│   ★ [开关] 审计账本                                           │
│   ○ ledger 路径 / maxBytes / rotateKeep、storage 轮转         │
│   ★ [开关] Debug 日志 → 打开后展开 Debug 设置面板：            │
│      ★ 级别: (摘要 summary ✓ | 详细 verbose)                 │
│      ○ 记录事件 chips、includeContent + 隐私提示、maxPreviewChars │
│      ○ 输出路径、maxBytes、rotateKeep                         │
│      ★ 状态（大小/条数/最近写入）+ [复制路径][最近记录][清空]  │
└─────────────────────────────────────────────────────────────┘
底部操作栏（行配置页）：左侧保存状态/需重载提示；右侧 [还原] [保存更改]
```

- **Tab 行为**：`role=tablist`，点击或方向键切换；`tabpanel` 隐藏非当前项；切换 Tab 不丢草稿；默认 `基础设置`。Tab 选择只保存在客户端视图状态（可后续记住），不写配置。
- **模式切换**：`简单模式` 默认；切换时只改变 `.advanced-only` 元素的可见性/渲染，不丢失未保存草稿；`ui.settingsMode` 持久化，新会话保持上次选择。简单模式下不显示高级项时，用一句轻提示告诉用户"切换高级模式可调整窗口数值、专家参数与日志路径"（不占大块空间）。
- 分组用微明度面块/留白分层，不每块套重边框；与宿主行配置页风格一致。
- 保存模式：行配置页接受 `form.state`/`form.mutate`，页面负责草稿与校验，底部操作栏（主操作在右），保存后若个别字段不能热更新，在操作栏上方显示提示条列出字段与原因（详见 §3.1 热重载策略）。若实现选择即改即存，则省略底部保存栏，但保持同样的错误/成功原位反馈。
- 原生表单增强保留为回退：`schemastery` 字段带 description，分组在描述中标注；client bundle 不可用时宿主原生表单仍可读。
- 运行态浮窗结构：

```
[composer 下方 dock 区]
 [ ▁▂▁▂ 54K / 90K · 97.4% ]   ← 单行胶囊 button（hover/active/focus 可见；超预算/冻结状态有文字或图标标记）

点击后 portal 到 body 的 popover（贴胶囊，空间不足翻转/平移）：
┌──────────────────────────────────┐
│ 窗口用量  54,120 / 90,112  tokens │
│ [Core][HEAVY][MID][LIGHT][Work]  │ 堆叠条（按配置比例/实际用量）
│ 分层：HEAVY 8K · MID 8K · work 36K · 其他 2K │
│ 缓存命中率 97.4%（52K / 54K）      │
│ 本会话：降级 x · 合并 x · 卸载 x · 拒绝 x │
│ Core Memory（只读预览，折叠长文）   │
│ [暂停压缩 / 恢复压缩]  [临时预设: 默认 ▾] │
│ [打开 Core Attention 设置]          │
└──────────────────────────────────┘
```

- 浮层固定定位由 `createPortal(..., document.body)` 渲染，按胶囊 bounding rect 定位；空间不足翻转或平移，保留视口 8px 安全边距；滚动/缩放重新定位；点击外部/Esc 关闭并把焦点还给胶囊；窄屏下左右留边、宽度不超过视口。
- 胶囊布局：不挤压输入栏；超长数字按 token 缩写（K/M）并保留 tooltip 完整值；加载/失败状态保持胶囊高度不跳动。

### 4.6 视觉、交互与可访问性细则

- **布局**：设置卡片遵循宿主内容宽度，不强行定宽；控件行使用 label 左、control 右，窄屏（容器 < 560px）改为纵向堆叠；文本域限宽行高；每个分组内同组间距小于组间距（8/12/18 的节奏）。
- **表单**：label 常驻，不用 placeholder 当 label；数字输入 `inputmode="numeric"`、`min/max/step`；非法值在字段下方说明（`role="alert"`/`aria-describedby`），提交失败聚焦首个错误；只读字段不显示成可编辑的禁用输入框，改为只读文本行；写失败保留草稿。
- **控件**：开关用原生 checkbox 样式化（可键盘空格切换，带 aria-checked 语义可用 role=switch 或原生 checkbox）；分段选择用原生 radio 组或 button + aria-pressed，选中态不只靠颜色（加粗/勾/边框）；折叠区用 button + aria-expanded；图标按钮有 aria-label。
- **对比度与焦点**：正文 ≥ 4.5:1；控件边界/图标 ≥ 3:1；焦点环使用宿主 focus token，清晰可见；所有交互可键盘到达；触屏目标 ≥ 44px（桌面指针目标 ≥ 24px）。
- **动效**：150ms 左右；loading 骨架不做长循环闪光；`prefers-reduced-motion` 下移除过渡。
- **状态覆盖**：加载中（宿主/配置/探活/更新/日志/状态请求）、只读（writable=false/namespace unavailable/routes unavailable）、空（无日志、无更新）、错误（配置写失败、探活失败、更新失败、日志读取失败）、长文本（路径/模型名/工作区路径）、超预算/冻结。
- **数据真实性**：堆叠条严格来自配置/状态数据；不伪造指标；缺失字段显示 "—" 并说明原因。

### 4.7 评审与验证计划（oil-ui-pro）

- 已创建可交互 HTML 效果图（入口 `12-31-dsh-settings-ui/prototype/index.html`，含 `settings.html` 设置页 + `pill.html` 运行态浮窗 + `shared.css` 共享样式），用于用户确认方向与密度；截图证据在 `prototype/shots/`。
- 实现阶段用 `shoot.mjs` 对目标视口（desktop 1280×800、窄屏 390×844）截取设置页与胶囊/浮层关键状态：默认、加载、只读、错误、长路径、超预算、冻结、popover 展开、debug 展开。真实 DSH Web 做冒烟走查。
- 首轮 `lint` 先过，再人工看图；保存类操作走一遍"保存 → 刷新 → 读回"和失败路径。
- 实现完成后派独立评审者按 `oil-ui-pro` 视觉评审协议，并补充领域说明："本次领域是产品工作区，先读 references/workspace-review.md"；表单提交流程加一轮轻量 UX 走查。评审不打分，按影响从大到小处理。

## 5. 实施顺序、风险与回滚

- 顺序：后端基础（配置 + 预设 + debug + 热重载 + 路由）→ 设置页 → 运行态浮窗 → 集成验收。
- 风险与缓解：
  - DSH 版本差异（`configForms` namespace、`plugins.row.config`、slot 名、Host `connection.fetch`）：运行时探测 + 降级只读/隐藏；以 DSH 0.2.2 本机与用户实际 0.3/0.4 桌面端双测。
  - 热重载风险：`orchestrator.reconfigure` 需覆盖 settings/plan/guards/offload/retriever/ledger/debug 等全部引用点，并用单测锁定"修改后下一次调用即生效、统计不丢、旧资源释放"；无法热应用的字段显式返回 `requiresReload` 并在 UI 提示，不静默失败。
  - 预设优先级风险：`cordis.patch.yml` 移除窗口显式值后要验证默认仍为 90K（`PRESETS.fusion` 完整 profile）；旧的 `preset: observe` 兼容映射到 `observeOnly`。
  - Client bundle 构建链引入：仅加 esbuild devDependency 和独立 build 脚本；保持 host tsc 构建不变；CI 增加 client 构建/类型检查。
  - Debug 日志隐私：默认只记元数据，内容摘要 opt-in + 截断 + 脱敏；写入 fail-open。
  - 状态路由依赖活跃 session 映射：生命周期钩子更新 + disposed 清理；session 不存在返回不可用。
- 回滚：`dsh.client` / `ui.showStatusPill` / `debug.enabled` 均默认安全；新增路由与配置字段向后兼容；出现问题时可通过配置关闭 debug/浮窗，或移除 client bundle 声明回退到 host-only 插件。

## 6. 已确认决策与剩余确认点

已确认（2026-12-31）：
1. 预设：给出清晰档位定义（tight 45K / fusion 90K / long 172K / ultra 245K）+ 独立 `observeOnly` 模式；`auto` 暂缓。
2. 更新检查：默认开启每日低频后台检查；发现更新后必须手动点击确认下载/更新（跳转 DSH 插件页更新确认流程）。
3. 设置承载：`plugins.row.config` 行配置页（独立页面、直接持有该行 `form`），长期维护性优于仅做 bundle 卡片。
4. 配置生效：尽量热重载；无法热更新的字段必须提示用户需要完整重载插件。
5. Debug：开关打开后展开 debug 设置面板；默认 `summary` 只记元数据，`verbose` 详细模式；`includeContent` 默认关闭并单独提示。

待用户确认：
- 上述 4 档预设数值（Core 4/8/16/32K、HEAVY/MID 收敛、Work 增大）是否接受；
- HTML 效果图（`12-31-dsh-settings-ui/prototype/index.html`，设置页 `settings.html` / 运行态浮窗 `pill.html`）的 Tab + 简单/高级模式、布局、密度与分组是否确认或需要调整。
