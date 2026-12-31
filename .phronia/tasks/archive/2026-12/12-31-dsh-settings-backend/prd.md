# DSH 配置模型、debug 日志与宿主 API

## Goal

扩展 `@core-attention/dsh` 的配置模型与 Host 能力，为设置界面、运行态浮窗与问题调查提供稳定的数据与接口：新增 debug/update/ui 配置分组、debug JSONL 记录、会话状态/冻结/临时预设、Embedding 探活、更新检查、存储与日志状态路由。

## 范围

- 在 `@core-attention/core` 的 settings 解析中加入 `debug`、`update`、`ui` 分组及默认值、环境变量覆盖与测试。
- 在 `@core-attention/runtime` 中新增 `DebugLog`（复用 `JsonlStore` 的有界轮转与权限），并将 orchestrator 现有决策/窗口/迁移/召回/卸载等事件接入记录器（summary/verbose 分级、脱敏、`includeContent` 控制）。
- 在 `@core-attention/dsh` 中：
  - 扩展 `configSchema`（字段描述、默认值、volatile 兼容）；
  - 引擎追踪活跃 session，支持会话级 Freeze 与临时预设覆盖；
  - 注册 `/api/core-attention/*` Host Fetch 路由（status、session-status、session-control、embedding/test、update/check、storage/stats、debug/tail、debug/clear）。
- 不实现客户端 UI（由 `12-31-dsh-settings-ui` 与 `12-31-dsh-runtime-pill` 消费）。

## 需求

### 配置

- 新增 `debug`：`enabled`(false)、`level`(`summary`|`verbose`，默认 `summary`)、`events`(类别数组，默认全部)、`includeContent`(false)、`maxPreviewChars`(200)、`path`(''=DSH 默认存储路径)、`maxBytes`(8388608)、`rotateKeep`(2)。
- 新增 `update`：`channel`(`latest`|`beta`，默认 `latest`)、`autoCheck`(**默认 `true`**，每日一次低频后台检查，带随机延迟与 24h 缓存)、`registry`('')。
- 新增 `ui`：`showStatusPill`(true)、`settingsMode`(`simple` | `advanced`，默认 `simple`)。
- 预设档位（见父任务设计 §2.1）：`tight` / `fusion` / `long` / `ultra` 均为完整窗口 profile，Core 按 4K/8K/16K/32K 递增、HEAVY/MID 收敛、Work 增大（tight 45,056 / fusion 90,112 / long 172,032 / ultra 245,760）；`observeOnly` 独立开关；兼容旧 `preset: observe`（映射为 `observeOnly: true`，预设名归一化）；`auto` 暂缓。
  - 修复 `cordis.patch.yml` 显式 `window.*` / `observeOnly` 覆盖预设的问题：patch 不再写这些字段，只保留 `preset: fusion` 等非窗口项；`PRESETS.fusion` 定义为 90K 完整 profile；用户显式覆盖窗口字段时仍按显式优先。
- 保持现有其他配置字段行为不变。
- 配置字段带 `.description()`；`configSchema` 兼容不支持 `.volatile()` 的 schemastery；Host 侧解析前解包 volatile 引用（含嵌套）。
- 环境变量（可选，沿用现有 `CORE_ATTENTION_*` 风格）：`CORE_ATTENTION_DEBUG`、`CORE_ATTENTION_DEBUG_LEVEL`、`CORE_ATTENTION_DEBUG_PATH`、`CORE_ATTENTION_DEBUG_INCLUDE_CONTENT`、`CORE_ATTENTION_DEBUG_MAX_BYTES`、`CORE_ATTENTION_DEBUG_ROTATE_KEEP`、`CORE_ATTENTION_UPDATE_CHANNEL`、`CORE_ATTENTION_UPDATE_AUTO_CHECK`、`CORE_ATTENTION_UI_SHOW_STATUS_PILL`、`CORE_ATTENTION_UI_SETTINGS_MODE`。
- 热重载：Host 监听 DSH 配置更新事件（`loader/volatile-update` / 设置保存），重新解析配置并调用 `orchestrator.reconfigure(newSettings)` 热应用；无法热应用的字段返回 `requiresReload` 列表供 UI 提示，绝不静默失效。

### Debug JSONL

- `DebugLog` 默认关闭；`enabled=false` 时零文件 I/O。
- 记录为单行 JSON，含 `v:1`、`ts`、`kind`、可选 `sessionId`；`kind` 至少覆盖 `config`、`session`、`window`、`decision`、`transition`、`offload`、`recall`、`embedding`、`tool`、`error`。
- `summary` 记录生命周期、配置摘要、每次 step 的窗口快照、决策与迁移/卸载、召回/Embedding 摘要、错误；`verbose` 额外包含候选 span、护栏判定、节点分类明细（不含正文）、命中 seq/score、embedding 批次耗时等。
- `includeContent=false` 时不记录任何消息正文/工具参数/输出正文；为 `true` 时只写 `contentPreview`（截断至 `maxPreviewChars`）并做脱敏（apiKey、Authorization、Bearer、`sk-` 等模式及配置中的密钥值）。
- 默认路径：`$DSH_HOME/storages/core-attention/debug.jsonl`，未设 `DSH_HOME` 时为 `~/.dsh/storages/core-attention/debug.jsonl`；自定义 `debug.path` 时使用该路径。
- 写入异常（权限/磁盘/非法路径）静默禁用 sink 并只告警一次，绝不打断模型 turn 或挤压正常 compaction 逻辑。

### 会话状态与控制

- 引擎维护活跃 session 映射（在 `agent/pre-step`、`agent/status`、`compactIfNeeded`、`summarize`、`windowSnapshot` 时更新；`session/disposed` 清理）。
- `session-status` 返回对应 session 的窗口快照（`total/cap/overBudget/tiers/transitions/declined/saturated/cache`）以及 `frozen`、`overridePreset`、`effectivePreset`、截断的 `coreMemory` 预览。
- Freeze：该会话的 `handlePressure`/压缩入口直接跳过（不压缩、不卸载、不注入召回），可恢复；状态仅存 Host 内存，重启清空。`context-overflow` 兜底语义在实现前与用户确认（默认建议保留基础 overflow 兜底以免会话崩溃，并在 UI 说明）。
- 临时预设：仅覆盖该会话的 window plan，可清除；不影响其他会话或持久化配置；实现需保证 `AttentionOrchestrator` 的窗口/快照/压力处理使用该会话的有效 plan。

### Host API

- 路由前缀 `/api/core-attention`，POST JSON；统一 `{ ok: true, value }` / `{ ok: false, error: { code, message } }`；通过 `ctx.connection.fetch.register` 注册；`connection` 不可用时安全跳过并 warn。
- `status`：版本、脱敏后的有效配置摘要、warnings、解析后的日志路径、ui。
- `session-status` / `session-control`：见父任务 `design.md` §3.3。
- `embedding/test`：接受草稿配置（baseURL/model/apiKey/apiKeyEnv/dimensions/timeoutMs），代理请求 `{baseURL}/embeddings`（`input:['ping']`），返回 `latencyMs`、`dimension`、`model` 或分类错误；超时 ≤10s；任何返回/错误消息不含密钥。
- `update/check`：按 `channel` 查询 npm registry（支持自定义 `registry`，默认 `https://registry.npmjs.org`），返回当前版本、目标版本、`updateAvailable`、Release 链接或错误；成功缓存 24h、失败短退避，离线 fail-open；默认开启每 24h 后台低频检查（带随机延迟、失败静默），绝不自动下载/更新。
- `storage/stats`：返回 ledger/debug/storage 配置与文件状态（路径、是否存在、字节数、行数可选）。
- `debug/tail`：返回最近 N 行（1–200，默认 50），文件不存在返回空数组。
- `debug/clear`：幂等清空当前 debug 日志，返回 `{ cleared: true, path }`。
- 配置更新通知/接口：`reconfigure` 成功即返回当前生效版本；若存在无法热应用的字段，提供 `requiresReload: string[]`（例如由 `/status` 返回）供 UI 提示。

## 验收标准

- [ ] `resolveSettings` 对新增 `debug/update/ui` 字段与 4 档预设 profile（tight/fusion/long/ultra）有默认值、显式配置/环境变量优先级与非法值 fallback；`observe` 旧预设兼容映射到 `observeOnly`；单测覆盖（`packages/core/tests/settings.test.mjs`）。
- [ ] 预设修复：默认（`cordis.patch.yml` 无显式 window/observeOnly）下 `preset=fusion` 得到 90,112 tokens；切 `tight` 得到 45,056（Core 4K/HEAVY 4K/MID 4K/Work 32K）；`long` 得到 172,032（Core 16K/HEAVY 32K/MID 16K/Work 104K）；`ultra` 得到 245,760（Core 32K/HEAVY 32K/MID 16K/Work 160K）；显式 `window.*` 仍优先且产生"自定义窗口"可识别状态。
- [ ] `DebugLog` 单测覆盖：默认关闭零写入；轮转；密钥/内容脱敏；`includeContent=false/true` 行为；写入失败不抛异常。
- [ ] Orchestrator 单测覆盖：debug 记录包含 window/decision/transition/recall/offload 等；session freeze 后 `handlePressure` 不产生 surface 修改/迁移并可恢复；临时预设只影响指定 session 且清除后恢复全局 plan。
- [ ] 热重载单测覆盖：`reconfigure` 后 plan/guards/offload/recall/embedding/ledger/debug 等下一次调用即按新配置生效；已有会话统计保留；旧 retriever/ledger/sink 资源释放；无法热应用的字段返回 `requiresReload`。
- [ ] `config-schema.ts` 所有字段带描述；支持 volatile 包装与解包单测；旧配置（无新增字段）解析结果不回退已有行为。
- [ ] `adapter-dsh` 单测覆盖：embedding 探活对本地 mock server 返回延迟/维度；鉴权失败/模型不存在/连接失败/超时/格式错误分类；错误与响应不含 apiKey；update/check 对 mock registry 的通道选择与版本比较；每日检查默认开启/可关闭/缓存；storage/debug 路由的文件统计与清空；session-status/control 在 fake session 下的响应。
- [ ] 关闭 debug 时无文件创建；开启后 JSONL 可解析且字段符合规范；设置 `includeContent=true` 时预览已截断且密钥被掩码。
- [ ] `pnpm --filter @core-attention/core test`、`--filter @core-attention/runtime test`、`--filter @core-attention/dsh test` 与 `pnpm check` 通过；`core`/`runtime` 依赖无新增 React/DOM。
