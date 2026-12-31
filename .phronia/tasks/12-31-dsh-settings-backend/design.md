# 后端设计：配置模型、debug 日志与宿主 API

## 1. 配置模型

### 1.1 新增 schema 片段（`adapter-dsh/src/config-schema.ts`）

```ts
debug: z.object({
  enabled: z.boolean(),
  level: z.string(),                 // 'summary' | 'verbose'（由 settings 解析收敛）
  events: z.array(z.string()),       // window/decision/transition/offload/recall/embedding/tools/errors/config
  includeContent: z.boolean(),
  maxPreviewChars: z.number(),
  path: z.string(),
  maxBytes: z.number(),
  rotateKeep: z.number(),
}),
update: z.object({
  channel: z.string(),               // 'latest' | 'beta'
  autoCheck: z.boolean(),
  registry: z.string(),
}),
ui: z.object({
  showStatusPill: z.boolean(),
}),
```

- 每个字段加 `.description(...)`（中英双语可通过 locale 或 description 英文；宿主原生表单至少可读）。默认值通过 `resolveSettings` 解析；schema 默认值可选（schemastery `.default`）。
- 增加 `volatileField(field)` 辅助（参考 dsh-context）：若字段节点有 `.volatile()` 则调用包装。新增字段和现有可编辑字段按需包装；`dsh-peers.d.ts` 补充 `volatile?(): SchemaNode`、`.role?()` 等 ambient 类型。
- 保持 `configSchema(extra)` 兼容未知透传键（`BasicCompactionEngine` 键）。

### 1.2 core settings 解析（`packages/core/src/settings.ts`）

- `ResolvedSettings` 新增：
  ```ts
  debug: { enabled: boolean; level: 'summary'|'verbose'; events: string[]; includeContent: boolean; maxPreviewChars: number; path: string; maxBytes: number; rotateKeep: number }
  update: { channel: 'latest'|'beta'; autoCheck: boolean; registry: string }
  ui: { showStatusPill: boolean }
  ```
- 默认值：debug off / summary / 全部类别 / includeContent false / 200 / '' / 8MiB / 2；update latest / false / ''；ui showStatusPill true。
- 非法值 fallback 并写 `warnings`（沿用现有风格）；`events` 过滤未知类别、去重；`level` 仅接受 summary/verbose；`channel` 仅 latest/beta；数字非负/整数校验。
- 环境变量加入 `ENV` 映射并在 `parseEnv` 读取：
  - `CORE_ATTENTION_DEBUG`（boolean）→ `debug.enabled`
  - `CORE_ATTENTION_DEBUG_LEVEL` → `debug.level`
  - `CORE_ATTENTION_DEBUG_PATH`（allowEmpty）→ `debug.path`
  - `CORE_ATTENTION_DEBUG_INCLUDE_CONTENT` → `debug.includeContent`
  - `CORE_ATTENTION_DEBUG_MAX_BYTES` / `CORE_ATTENTION_DEBUG_ROTATE_KEEP`
  - `CORE_ATTENTION_UPDATE_CHANNEL` → `update.channel`
  - `CORE_ATTENTION_UI_SHOW_STATUS_PILL` → `ui.showStatusPill`
- 显式 config > env > preset > default 的既有优先级不变。
- 新增测试：默认值、显式/ env 覆盖、非法值 warnings、events 过滤、与现有字段无冲突。

### 1.3 volatile 解包与保存生效

- `adapter-dsh/src/engine.ts` 构造前递归解包 config：若值对象含 `.get()` 函数（Volatile ref）则调用 `.get()`；对 plain object/array 递归。
- 另外暴露一个 `readConfig(config)` 辅助，用于 Host 路由动态读取 `debug`/`update`/`ui` 当前值（如果宿主提供 volatile 更新）；若 `config` 是普通对象则直接读。
- **生效语义**（与父设计一致）：
  - `debug`：DebugSink 持有一个 `getDebugSettings()` 回调（每次写记录时读取当前值）而不是只在构造时快照；因此保存后新记录按新级别/开关工作（若 DSH 把 config 作为 volatile 更新引用；若宿主不触发更新，则下次插件重载生效）。
  - `update`/`ui`：路由/设置页读取最新值；客户端卡片 `ui.showStatusPill` 通过 configForms 快照即时响应。
  - 核心配置（`preset`/`window`/`guards`/`offload`/`recall`/`ledger`/`storage`/`sessionScope`/`disabledWorkspaces`）：沿用插件构造时解析；在 README/设置页提示保存后重载插件生效（用户确认问题 4 后如要求热更新再扩展）。

## 2. DebugLog 设计（`packages/runtime/src/debug-log.ts`）

### 2.1 类型与接口

```ts
export interface DebugSettings {
  enabled: boolean
  level: 'summary' | 'verbose'
  events: readonly string[]
  includeContent: boolean
  maxPreviewChars: number
  path: string
  maxBytes: number
  rotateKeep: number
}

export interface DebugRecord { v: 1; ts: number; kind: string; sessionId?: string; [key: string]: unknown }

export class DebugLog {
  constructor(options: { getSettings: () => DebugSettings; warn?: (msg: string, err?: unknown) => void })
  enabled(): boolean
  record(kind: string, payload: Record<string, unknown>, opts?: { level?: 'summary'|'verbose'; sessionId?: string }): void
  preview(text: string): string | undefined   // includeContent=false → undefined; true → redact + truncate
  redact(text: string): string
  path(): string
  close(): void
}
```

- 内部持 `JsonlStore`；当 `path` 改变或从 disabled→enabled 时重建 store；写入失败捕获后禁用 store 并 warning 一次（不抛异常）。
- 若 `events` 不包含该 kind 映射类别则跳过；`level==='verbose'` 要求记录级 `level` 为 verbose 时才写。
- `ts` 用 Date.now()；记录字段值必须是 JSON 可序列化，避免循环引用（必要时浅拷贝/截断字符串）。

### 2.2 脱敏规则

- 从 settings 中收集已知密钥值（如 `recall.embedding.apiKey` 非空值）并替换为 `[REDACTED]`；`apiKeyEnv` 的名字本身可以记录（不是密钥），但对应环境变量值若出现在文本中也要替换。
- 正则模式：`Bearer\s+\S+`、`(?i)(api[_-]?key|authorization|token|secret)\s*[:=]\s*\S+`、`sk-[A-Za-z0-9_-]{8,}` 等，替换为 `[REDACTED]`。
- `contentPreview`：先 redact，再按 `maxPreviewChars` 截断（0 表示不写预览）；只对明确标记为内容预览的字段调用，不自动记录所有文本。
- 配置摘要记录必须白名单化字段：不直接 JSON.stringify 整个 config；embedding 只记录 `{enabled, baseURL, model, apiKeyEnv, hasApiKey, dimensions, timeoutMs, vectorWeight, rrfK}`。

### 2.3 记录点（orchestrator + adapter）

- `orchestrator.observeStep` / `handlePressure`：
  - `window`（每次 step 的 accounting：total、work、cap、overBudget、tierTokens/tierCounts、step、saturated 等；`verbose` 加各节点 seq/kind/tokens 摘要）；
  - `decision`（已有 `ledger.decision` 调用点同步写 debug，带 reason/action/op/to/span/accountedTokens/cap；`verbose` 加 guards 细节）；
  - `transition`（提交成功时，op/to/span/fromTokens/shadowedTokens）；
  - `offload`（入站卸载 attempt/commit，seq/tokens/previewChars/reason）；
  - `recall`（注入块写入/召回签名变化：retriever mode、query hash/长度、hits、injected、injection chars；`includeContent` 才含 query/摘要预览）；
  - `embedding`（由 hybrid retriever 通过 `onWarn` 或新增回调上报；至少记录请求批次数量、dimensions、latencyMs、ok/errorCode；可在 retriever-hybrid 增加可选 `onDebug` 回调，或由 adapter 包装 retrieverFactory 记录请求级事件；优先在 retriever-hybrid 内部通过可选 observer 上报，避免重复请求）。
- `adapter-dsh/engine`：
  - `config`（启动时脱敏有效配置摘要与 warnings；配置变更时再次记录）；
  - `session`（session discovered/idle/disposed/frozen/unfrozen/preset set/clear）；
  - `tool`（`search_history`/`read_history`/`window_status`/`update_core_memory` 执行成功/失败，名称、耗时、hits，不记参数正文）；
  - `error`（现有 `_warn` 和关键 catch 点，message + stack 截断）。
- 关闭时：所有记录调用先判 `enabled()`/`events`，零 I/O。

### 2.4 与 Ledger 的关系

- 默认 DSH 配置下 `ledger.path` 为空；debug 独立路径不影响 ledger。若用户设置了 `ledger.path`，两者同时存在，互不覆盖；设置页分别展示。
- 不修改现有 ledger 记录格式，避免破坏 CLI `inspect`/`replay`。

## 3. 会话状态与控制

### 3.1 活跃会话映射

- `CoreAttentionDshEngine` 新增 `_sessions = new Map<string, { session: DshSession; lastSeen: number }>()`，上限保护（如 256，超限淘汰最旧）以防泄漏。
- 记录点：`agent/pre-step`、`agent/status`、`compactIfNeeded`、`summarize`、`windowSnapshot`、`_hostFor`。
- `session/disposed` 调用 `_forgetSession` 时删除，并清理 `_frozen`、`_overridePresets`、pending 等。

### 3.2 Freeze / 临时预设

- `_frozenSessions = new Set<string>()`；`isFrozen`/`setFrozen`。
- `compactIfNeeded`（压力触发）：若 `isFrozen(sessionId)` 返回 `null`（`context-overflow` 紧急路径是否跳过？设计选择：Freeze 表示暂停压缩，包括 overflow 时也不压缩，但需要用户明确；建议 `context-overflow` 仍返回 `super.compactIfNeeded`？用户说"一键暂停压缩"，为安全起见 Freeze 仅暂停常规压力压缩，context-overflow 仍走基础 overflow 处理以免会话崩掉；在 UI 文案写"暂停常规压缩"并说明 overflow 仍兜底。或者严格 Freeze 全部。请在实现前与用户确认/采用更安全语义：暂定 Freeze 跳过 `handlePressure`（常规压力），`context-overflow` 保留 super 兜底并在文档说明。）
- `_overridePresets = new Map<string, PresetName>()`；临时预设改变时：
  - `orchestrator` 需支持 per-session plan。设计：在 `AttentionOrchestrator` 增加 `setSessionPreset(sessionId, preset|null)` 与内部 `effectiveSettingsFor(sessionId)`/`planFor(sessionId)`；`windowFor(sessionId)` 使用有效 plan 创建 `SessionWindow`；预设变化时删除该 session 的 window（重建）或保留并更新 `win.plan`（`SessionWindow.plan` 是 public 可变，可直接赋值新 plan；保留统计）。`windowSnapshot()` 使用 `planFor(sessionId)` 计算 cap/overBudget；`handlePressure` 内所有 `this.settings.plan`/`plan` 替换为有效 plan；`recall`/guard/offload 用全局 settings（临时预设只覆盖窗口 plan，与 core `PRESETS` 仅包含 window 覆盖一致；`observe` 预设的 `observeOnly` 若作为临时预设需同时覆盖 observeOnly；建议有效配置解析同样合并 `PRESETS[override]`）。
  - 清除 override 时删除 map 并更新 window plan。
- 测试：fake session + fake host 下 freeze 不迁移、可恢复；override 仅影响对应 session；disposed 清理。

## 4. Host 路由

### 4.1 注册与通用

- 新文件 `adapter-dsh/src/routes.ts`（或拆 `routes/*.ts`）：
  - 依赖 `ctx.get('connection') as { fetch?: { register? } }`；`mountPostRoute(ctx, path, handler, label)` 模式参考 dsh-context：`connection.fetch.register({ path, methods:['POST'], requestBody:'buffered', fetch })`，用 `ctx.effect` 包裹。
  - 解析 JSON body 容错；错误返回 `{ ok:false, error:{ code, message } }` 并设对应 HTTP 状态（400/404/500），但客户端统一按 envelope 读。
  - 超时/网络错误一律捕获，不传播到 Cordis 主流程。
- 路由路径常量与客户端共享命名（可用 `src/shared/routes.ts` 或客户端本地常量；注意不要从 client 运行时导入 host 值——客户端拷贝常量或仅类型共享，遵循 DSH 客户端纯度约束）。

### 4.2 各路由细节

- **`/status`**：版本读取（`createRequire(import.meta.url)('../package.json').version` 或 `readFileSync`）；`effectiveSettings` 从引擎 `orchestrator.settings` 生成脱敏摘要（参考调试配置摘要白名单）；`resolvedPaths` 含 ledger path（空=内存）与 debug 默认/自定义路径；`warnings` 来自 settings。
- **`/session-status`**：从 `_sessions` 找 session；找不到返回 `{ available: false }`；构造 host port 调 `orchestrator.windowSnapshot(host)`；`frozen`/`overridePreset`/`effectivePreset` 来自 engine；`coreMemory` 通过 `orchestrator.coreMemory.get(new DshSessionLogPort(session))` 截断（如 800 字符）返回（若为空返回 `''`）。
- **`/session-control`**：校验 `sessionId`、`action`、`preset`，更新 engine 状态；返回当前 frozen/overridePreset；未知 session 返回 `{ ok:false, error:{ code:'session-not-found' } }` 或 `{available:false}`（UI 按不可用处理）。
- **`/embedding/test`**：
  - 参数：`baseURL`、`model`（字符串，trim）、`apiKey`/`apiKeyEnv`（可选；解析规则与 `resolveEmbeddingApiKey` 一致：inline > env > saved settings）、`dimensions`（整数 ≥0）、`timeoutMs`（正数，clamp ≤10000，默认 5000）。
  - 校验 baseURL 为 http/https；拼 `/embeddings`（处理末尾 `/` 与是否已带 `/embeddings`）；请求体 `{ model, input: ['ping'], ...(dimensions>0?{dimensions}:{}) }`；`Authorization: Bearer <key>` 仅在有 key 时携带。
  - 计时 `performance.now()`；解析 `data[0].embedding.length` 或 `data[0].embedding` 数组；返回 latencyMs 取整、dimension、model（响应 model 或请求 model）。
  - 错误分类：非 http(s) `invalid-url`；AbortError/TimeoutError `timeout`；fetch TypeError `connection-failed`；401/403 `unauthorized`；404 或错误消息含 model/not found `model-not-found`；其他非 2xx `http-error`（带 status，消息截断、脱敏）；JSON 解析失败或无 embedding `malformed-response`。
  - 绝不在返回值/日志中包含 apiKey；错误消息也过 redact。
- **`/update/check`**：
  - `channel` 默认读当前配置（`update.channel`），校验 latest/beta（也接受 `stable`→`latest` 归一化）；`registry` 默认当前配置或 `https://registry.npmjs.org`；规范化去掉末尾 `/`。
  - `GET {registry}/@core-attention%2Fdsh`，`accept: application/json`，`AbortSignal.timeout(8000)`；读 `dist-tags[channel]`；版本比较用 semver-like 实现（仓库无 semver 依赖；可写简单比较器支持 `x.y.z` 与 prerelease，或比较 `latest` 即可：有 `latest` 且 != current 即 updateAvailable；建议实现轻量版本比较测试）。返回 `releaseUrl = https://github.com/core-attention/core-attention/releases/tag/v${latest}`（去掉已有 v）。
  - 缓存：内存 Map keyed registry+channel，成功 TTL 1h，失败 TTL 30s；`ctx.effect` 清理 timers/无定时器也可。失败返回 `{ ok:true, value:{ currentVersion, channel, latestVersion:null, updateAvailable:null, checkedAt, error:{code,message} } }` 还是 `ok:false`？建议业务失败返回 `ok:true` + `error` 字段，让 UI 显示可恢复错误；HTTP 传输层失败才 `ok:false`。与设计一致即可。
- **`/storage/stats`**：解析 ledger.path（空=memory）、debug 解析路径；`statSync` 容错；返回 bytes/存在性；debug 行数可以不数或快速统计（大文件不读；可返回 undefined/省略）；不创建目录/文件。
- **`/debug/tail`**：读文件尾部（最多读最后 ~512KB，按行分割取最后 N 行）；文件不存在返回空数组；每行原样字符串；不抛错。
- **`/debug/clear`**：若文件存在，清空内容（保留轮转文件也可删除；建议 truncate 当前文件并保留 `.1..N` 或全部 unlink；语义在 UI 说明"清空当前调试日志"）；幂等。

## 5. 测试与验证

- core：`packages/core/tests/settings.test.mjs` 增加 debug/update/ui 默认/覆盖/非法值/环境变量。
- runtime：新增 `packages/runtime/tests/debug-log.test.mjs`（关闭零写入、轮转、脱敏、preview、写失败不抛）；`runtime.test.mjs` 或新文件覆盖 orchestrator debug 事件、freeze/override。
- adapter：`packages/adapter-dsh/tests/adapter.test.mjs` 增加 config schema 描述/解包、embedding test server、update mock（可 stub fetch）、storage/debug 文件、session 状态/控制（fake session + 直接调用导出 handler 或轻量 Route 注册 mock）。
- 验证命令：`pnpm --filter @core-attention/core build && pnpm --filter @core-attention/core test`；runtime、dsh 同理；最后 `pnpm check`。
- 手动：在隔离 profile 中启动 DSH，确认关闭 debug 不创建文件；开启后 `~/.dsh/storages/core-attention/debug.jsonl` 有记录；路由用 curl/浏览器验证。
