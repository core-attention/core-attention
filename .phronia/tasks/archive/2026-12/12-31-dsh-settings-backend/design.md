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
  autoCheck: z.boolean(),            // 默认 true：每日低频检查
  registry: z.string(),
}),
ui: z.object({
  showStatusPill: z.boolean(),
  settingsMode: z.string(),          // 'simple' | 'advanced'
}),
```

- 每个字段加 `.description(...)`（中英双语可通过 locale 或 description 英文；宿主原生表单至少可读）。默认值通过 `resolveSettings` 解析；schema 默认值可选（schemastery `.default`）。
- 增加 `volatileField(field)` 辅助（参考 dsh-context）：若字段节点有 `.volatile()` 则调用包装。新增字段和现有可编辑字段按需包装；`dsh-peers.d.ts` 补充 `volatile?(): SchemaNode`、`.role?()` 等 ambient 类型。
- 保持 `configSchema(extra)` 兼容未知透传键（`BasicCompactionEngine` 键）。

### 1.2 core settings 解析（`packages/core/src/settings.ts`）

- **预设档位重构**（对应父设计 §2.1）：
  - `PresetName` 扩展：`'fusion' | 'tight' | 'long' | 'ultra' | 'observe'`（`observe` 仅作兼容别名）。
  - `PRESETS` 定义完整窗口 profile（冻结对象）：
    - `tight`: `{ window: { coreMemory: 4096, heavy: 4096, mid: 4096, light: 0, work: 32768 } }` → 45,056;
    - `fusion`: `{ window: { coreMemory: 8192, heavy: 8192, mid: 8192, light: 0, work: 65536 } }` → 90,112;
    - `long`: `{ window: { coreMemory: 16384, heavy: 32768, mid: 16384, light: 0, work: 106496 } }` → 172,032;
    - `ultra`: `{ window: { coreMemory: 32768, heavy: 32768, mid: 16384, light: 0, work: 163840 } }` → 245,760;
    - `observe`: `{ observeOnly: true }`（兼容旧配置；若同时传 `preset: observe`，`resolvePresetName` 可保留字符串或归一化为 `fusion + observeOnly: true`，需在测试中明确；建议保留 `preset: 'observe'` 兼容但 UI 不再展示该档位）。
  - 优先级仍为 explicit config > env > preset > default；`PRESETS.fusion` 为完整 profile 后，默认无显式 window 配置时 cap = 90,112。
  - `cordis.patch.yml` 移除 `window.*` 与 `observeOnly` 显式值（由后端任务修改），避免覆盖 preset；若显式配置了任意 `window.*`，解析结果标记 `windowOverridden: true`（新增到 `ResolvedSettings` 供 Host/UI 显示"自定义窗口"）。
  - 旧测试中 `TIGHT_CAP = 139264` 等按新 profile 更新；新增 4 档 cap 断言与显式覆盖测试。
- `ResolvedSettings` 新增：
  ```ts
  debug: { enabled: boolean; level: 'summary'|'verbose'; events: string[]; includeContent: boolean; maxPreviewChars: number; path: string; maxBytes: number; rotateKeep: number }
  update: { channel: 'latest'|'beta'; autoCheck: boolean; registry: string }
  ui: { showStatusPill: boolean; settingsMode: 'simple'|'advanced' }
  windowOverridden?: boolean
  ```
- 默认值：debug off / summary / 全部类别 / includeContent false / 200 / '' / 8MiB / 2；update latest / **autoCheck true** / ''；ui showStatusPill true / settingsMode `simple`。
- 非法值 fallback 并写 `warnings`（沿用现有风格）；`events` 过滤未知类别、去重；`level` 仅接受 summary/verbose；`channel` 仅 latest/beta；`settingsMode` 仅 simple/advanced；数字非负/整数校验。
- 环境变量加入 `ENV` 映射并在 `parseEnv` 读取：
  - `CORE_ATTENTION_DEBUG`（boolean）→ `debug.enabled`
  - `CORE_ATTENTION_DEBUG_LEVEL` → `debug.level`
  - `CORE_ATTENTION_DEBUG_PATH`（allowEmpty）→ `debug.path`
  - `CORE_ATTENTION_DEBUG_INCLUDE_CONTENT` → `debug.includeContent`
  - `CORE_ATTENTION_DEBUG_MAX_BYTES` / `CORE_ATTENTION_DEBUG_ROTATE_KEEP`
  - `CORE_ATTENTION_UPDATE_CHANNEL` → `update.channel`
  - `CORE_ATTENTION_UPDATE_AUTO_CHECK` → `update.autoCheck`
  - `CORE_ATTENTION_UI_SHOW_STATUS_PILL` → `ui.showStatusPill`
  - `CORE_ATTENTION_UI_SETTINGS_MODE` → `ui.settingsMode`
- 显式 config > env > preset > default 的既有优先级不变。
- 新增测试：默认值、显式/ env 覆盖、非法值 warnings、events 过滤、4 档 profile cap、`windowOverridden`、`preset: observe` 兼容、与现有字段无冲突。

### 1.3 volatile 解包与热重载

- `adapter-dsh/src/engine.ts` 构造前递归解包 config：若值对象含 `.get()` 函数（Volatile ref）则调用 `.get()`；对 plain object/array 递归。另保留 config 引用/读取函数供后续重新解析。
- **热重载（默认）**：
  - 监听 `ctx.on('loader/volatile-update', ...)`（若宿主版本触发；同时可在配置保存后的 settings/document-updated 或手动 `/status` 时检测配置差异）；重新解析 `resolveSettings(unwrapConfig(config), env)`。
  - 调用 `orchestrator.reconfigure(newSettings)`（见 §2.5）热应用；重建 retriever factory（embedding 变化时）并交给 orchestrator 更新；
  - 同步 DebugLog 的 live settings（`getSettings` 回调返回最新 settings.debug）与 UpdateChecker 的配置读取；
  - Diff 当前配置与上一次生效配置，生成 `requiresReload: string[]`：预期全部核心字段可热应用空数组；若某字段无法热应用（如运行上下文不支持重建的服务级项），记录字段路径+原因并通过 `/status` 返回给 UI 提示，同时日志 warn。
  - 配置更新失败时保留旧配置继续运行（fail-open）并记录 warning，不抛断插件。
- **`AttentionOrchestrator.reconfigure(settings)` 设计（§2.5）**：
  - 将 `settings`、`guards`、`offload` 改为可变字段或内部 `_settings`；更新 `plan`（所有现存 SessionWindow 的 `plan` 引用同步更新，保留统计）；更新 `coreMemory.maxTokens`（将该字段改为可变或新增 `setMaxTokens`）；
  - `recall` 非 embedding 字段直接更新；embedding 变化通过 `retrieverFactory` 回调/方法替换 `LogIndex` 的 retriever 工厂并清空或惰性失效已有 retriever/向量缓存；
  - `ledger` 变化：重建 `Ledger`/`JsonlStore`（enabled/path/maxBytes/rotateKeep），保留已有内存统计或迁移；释放旧 store；
  - `sessionScope`/`disabledWorkspaces`/`observeOnly`/`auto`/`localFold` 读取最新字段；
  - 不重建 orchestrator 对象，避免丢失 per-session windows/usage/cache/logIndex 状态；
  - 单测锁定：修改 window cap 后下一次 `handlePressure`/`windowSnapshot` 使用新值；已有会话 transitions 统计保留；embedding 变更后检索使用新 retriever；ledger path 变更后新记录写新文件；返回/记录无法热应用的字段（若有）。
- 其他宿主未提供 volatile 更新事件时：`/status` 可返回当前已生效配置；设置页在保存后通过 `/status` 对比并提示需完整重载（如发生）。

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
  - 缓存：内存 Map keyed registry+channel，成功 TTL 24h，失败 TTL 30s；默认开启每日低频后台检查（`update.autoCheck: true`）：启动后随机延迟（如 30s–5min）触发一次，之后每 24h 一次（带 jitter），结果写入缓存供 `/update/check` 或 `/status` 读取；检查失败静默（warn 日志），绝不抛到主流程；**只查询版本，绝不下载/替换**。
  - `ctx.effect` 清理定时器；定时器 `unref()` 避免阻止进程退出。
  - 失败返回 `{ ok:true, value:{ currentVersion, channel, latestVersion:null, updateAvailable:null, checkedAt, error:{code,message} } }`，让 UI 显示可恢复错误；HTTP 传输层失败才 `ok:false`。与设计一致即可。
- **`/storage/stats`**：解析 ledger.path（空=memory）、debug 解析路径；`statSync` 容错；返回 bytes/存在性；debug 行数可以不数或快速统计（大文件不读；可返回 undefined/省略）；不创建目录/文件。
- **`/debug/tail`**：读文件尾部（最多读最后 ~512KB，按行分割取最后 N 行）；文件不存在返回空数组；每行原样字符串；不抛错。
- **`/debug/clear`**：若文件存在，清空内容（保留轮转文件也可删除；建议 truncate 当前文件并保留 `.1..N` 或全部 unlink；语义在 UI 说明"清空当前调试日志"）；幂等。

## 5. 测试与验证

- core：`packages/core/tests/settings.test.mjs` 增加 debug/update/ui 默认/覆盖/非法值/环境变量；4 档预设 cap、`windowOverridden`、`preset: observe` 兼容。
- runtime：新增 `packages/runtime/tests/debug-log.test.mjs`（关闭零写入、轮转、脱敏、preview、写失败不抛）；`runtime.test.mjs` 或新文件覆盖 orchestrator debug 事件、freeze/override、`reconfigure` 热更新与资源释放。
- adapter：`packages/adapter-dsh/tests/adapter.test.mjs` 增加 config schema 描述/解包、embedding test server、update mock（可 stub fetch、每日检查定时器可注入 fake now/setTimeout）、storage/debug 文件、session 状态/控制（fake session + 直接调用导出 handler 或轻量 Route 注册 mock）、配置更新监听→reconfigure→requiresReload。
- 验证命令：`pnpm --filter @core-attention/core build && pnpm --filter @core-attention/core test`；runtime、dsh 同理；最后 `pnpm check`。
- 手动：在隔离 profile 中启动 DSH，确认关闭 debug 不创建文件；开启后 `~/.dsh/storages/core-attention/debug.jsonl` 有记录；修改窗口/召回配置后无需重载即生效（或看到 requiresReload 提示）；路由用 curl/浏览器验证。
