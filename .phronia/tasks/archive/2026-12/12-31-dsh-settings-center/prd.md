# DSH 设置中心、运行态浮窗与调试日志

## Goal

为 `@core-attention/dsh` 增加类似 `dsh-context` 的全功能设置界面、会话运行时状态浮窗，以及可按需开启的 debug JSONL 日志，方便日常配置、状态感知与问题调查。本轮先完成任务拆分、设置项规划与 `oil-ui-pro` 界面方案，经用户确认后再进入实现。

## 背景与现状

- `@core-attention/dsh@0.1.2` 只有后端插件：`static Config = configSchema()` 暴露配置项，DSH 宿主可渲染基础扁平表单；没有 `dsh.client` 客户端入口、自定义设置页或运行时 UI。
- 配置字段约 40 个，平铺无分组、无描述、无校验提示；Embedding 配置没有连通性测试；没有版本/更新通道检查。
- 运行时已有 `windowSnapshot`（用量、上限、分层 token、迁移/拒绝计数、缓存命中率），但没有会话内浮窗或会话级暂停控制。
- `Ledger` 已支持有界 JSONL 写入，但 DSH 默认配置下 `ledger.path` 为空，实际只在内存中记录；缺少面向问题调查的、可开关的详细 debug 日志。
- 参考项目 `dsh-context` 使用 `dsh.client` + `configForms` + `plugins.bundle.config` 实现全功能设置卡片；运行时浮窗可挂 DSH Conversation 的 `conversation.composer.dock` 槽位。
- 提案中的 `long` / `ultra` / `auto` 预设和 `~/.core-attention/` 知识库治理项在当前代码中不存在，需要明确取舍（见"待确认问题"）。

## 需求

### R1 全功能设置界面（类似 dsh-context）

- 在 DSH Web/Desktop 的插件详情页提供独立配置页：通过 `plugins.row.config`（key `@core-attention/dsh#core-attention-compaction`）注册完整设置页面，页面带自己的标题/面包屑与保存控件，使用 DSH 现有视觉系统与 token。相比 `plugins.bundle.config` 卡片，行配置页与配置条目（`core-attention-compaction`）一一对应、直接拿到该条目的 `form`（state + mutate），更适合长期维护与多行扩展。
- 设置项按功能 Tab 拆分并区分复杂度：**基础设置 / 召回增强 / 审计与调试** 三个 Tab；顶部提供 **简单模式（默认）/ 高级模式** 切换，简单模式只显示常用判断项，高级模式才显示窗口数值、收敛参数、专家参数、完整日志/路径等。所有字段有中文/英文标签与说明、边界校验、只读/加载/出错状态。切换 Tab 或模式不丢草稿。
- 覆盖范围：基础与预设、工作窗口与预算、卸载与安全护栏、混合召回与 Embedding、审计/存储/debug、更新通道、存储与日志治理。
- 通过 DSH 配置表单（`props.form` 优先，`configForms.get(entryId)` 兜底）读取和写入，持久化到 DSH settings 文档；保存后重新打开仍能读回。
- 尽量热重载：保存后由 Host 重新解析配置并热更新运行中的 orchestrator；只有确实无法热更新、必须完整重载插件的字段，才在设置页明确提示用户（列出字段与原因）。
- 保留/增强 DSH 原生 `schemastery` 表单的描述与多语言文案，确保在没有客户端 bundle 的部署仍有可读的基础表单。

### R1a 预设与等级定义

- 预设是 Core Attention 的**窗口预算档位**（窗口上限与各层预算），不是算法模式；另提供独立的**只观察模式**（`observeOnly`）。
- v1 提供 4 个预算档位（均为完整 profile），Core Memory 按 4K/8K/16K/32K 递增，HEAVY/MID 保持克制，更多预算给逐字 Work 区：
  - `tight` 紧凑约 45K：Core 4K + HEAVY 4K + MID 4K + LIGHT 0 + Work 32K = 45,056 tokens；
  - `fusion` 标准约 90K（默认）：Core 8K + HEAVY 8K + MID 8K + LIGHT 0 + Work 64K = 90,112 tokens；
  - `long` 长窗口约 172K：Core 16K + HEAVY 32K + MID 16K + LIGHT 0 + Work 104K = 172,032 tokens；
  - `ultra` 超长约 245K：Core 32K + HEAVY 32K + MID 16K + LIGHT 0 + Work 160K = 245,760 tokens。
- `observe`（只观察）作为 `observeOnly` 开关/模式展示：记录窗口与决策，但不执行压缩、卸载与召回注入；兼容旧的 `preset: observe`（映射到 `observeOnly: true`）。
- `auto`（按模型窗口自适应）暂缓：当前没有可靠的宿主模型窗口信息，v1 不做。
- 修复当前 DSH 配置下 `cordis.patch.yml` 显式 `window.*` / `observeOnly` 覆盖 preset 导致切换预设不生效的问题；若用户手动覆盖了窗口字段，UI 明确显示"自定义窗口"并提供"恢复预设值"。
- UI 用预设卡片展示档位名称、总上限、各层分配与适用场景；切换档位时同步更新窗口字段。

### R2 运行时浮窗

- 在会话输入区（`conversation.composer.dock`）挂载轻量状态胶囊，显示当前窗口用量 / 上限与缓存命中率（如 `54K / 90K · 97.4%`）。
- 点击展开浮层（portal 到 `document.body`），显示分层分布（Core Memory / HEAVY / MID / LIGHT / Work 或实际层级）、压缩/卸载累计、Core Memory 只读预览。
- 支持会话级暂停压缩（Freeze / 恢复）与临时切换预设（不改全局配置）。
- 受 `ui.showStatusPill` 设置控制显隐；加载、无数据、超预算、失败、已暂停等状态可辨；不阻塞会话主链路。

### R3 Debug JSONL 日志

- 新增 `debug` 配置分组，默认关闭；设置页的 debug 开关打开后立即展开一个 debug 设置面板（级别、事件类别、内容摘要、路径、轮转、日志状态与操作），关闭时折叠隐藏详细项。
- 开启后把更详细的运行记录写到独立 JSONL 文件（与常规 ledger 分离或明确区分），支持轮转上限、级别与事件类别。
- 级别：`summary`（默认，只记元数据）/ `verbose`（详细模式，记录更多候选、护栏、命中与耗时数据方便调查）。
- 默认不记录消息正文；如需内容摘要必须显式开启 `includeContent` 并截断，同时做密钥/凭证脱敏（绝不写 apiKey、Authorization、环境变量密钥）。
- 写入失败、磁盘不可用、日志路径无效等绝不能影响模型 turn；必须 fail-open。
- 设置界面能查看日志路径、大小/条数、最近记录预览，并支持清空（需确认）。

### R4 Embedding 连通性测试

- 在设置页提供快捷模板（oMLX / Ollama / OpenAI 兼容云端）与"测试连接"按钮。
- 后端代理发起一次轻量 `/v1/embeddings` 请求，返回延迟、向量维度或可读错误原因（鉴权失败、模型不存在、连接失败、超时、格式错误等）。
- 测试使用当前表单草稿值（未保存也可测），绝不在响应或前端回显明文 API Key。

### R5 更新通道与版本检查

- 设置页展示当前安装版本、更新通道（`latest` 稳定版 / `beta` 预览版）、可选自定义 registry（默认官方 npm 源），以及"检查更新"按钮。
- 后端查询 npm registry 对应 dist-tag 并比较版本，返回是否有更新、目标版本与 Release 链接；超时/离线 fail-open，不阻塞启动。
- 自动检查默认开启：每日一次低频后台检查（带随机延迟、结果缓存 24h），失败静默/可手动重试；用户可关闭。
- 发现新版本只做提示与"查看更新 / 去更新"入口；下载与更新必须由用户手动点击确认（跳转 DSH 插件页的更新确认流程），不在后台自动下载或替换运行中的插件。

### R6 存储与日志治理

- 展示 ledger 与 debug 日志的路径、文件大小、轮转配置；提供复制路径、清空 debug 日志等本地操作。
- 提案中的"各项目知识条数 / 向量缓存占用"在当前代码没有持久化数据来源；v1 只展示真实存在的账本/日志/存储配置，知识治理明确标为延后。

### R7 兼容性与安全边界

- `@core-attention/core` 与 `@core-attention/runtime` 不引入 React 或浏览器依赖；客户端代码只在 `@core-attention/dsh` 的 client bundle 中。
- 支持 DSH Web/Desktop；DSH 版本范围与现有插件声明一致并覆盖 0.3/0.4 的差异探测（`configForms`、slot、Host 路由不可用时降级隐藏或只读）。
- 所有外部请求（Embedding 探活、npm 版本检查）由 Host 端发起，设置 8–10s 超时，严格 fail-open；API Key 只写不回显。
- 无客户端 bundle 能力的环境（headless CLI、旧版本 DSH）不得报错或影响原有压缩/召回功能。

### R8 非目标（本任务不默认包含）

- 不做跨会话的全局"上下文洞察仪表盘"（dsh-context 的 Insights/heatmap 等）。
- 不做在线自动安装/替换正在运行的插件包。
- 不实现新的持久知识库或向量缓存存储。
- 不重做提案中的 `long` / `ultra` / `auto` 预设，除非用户在确认时明确要求纳入。

## 任务拆分

| 子任务 | 目录 | 交付物 | 依赖顺序 |
| --- | --- | --- | --- |
| 后端基础：配置模型、debug 日志与宿主 API | `12-31-dsh-settings-backend` | 配置 schema 扩展（debug/update/ui）、volatile 兼容、DebugSink、session 状态/控制、Embedding 探活、更新检查、存储统计路由及测试 | 1 |
| 客户端设置界面 | `12-31-dsh-settings-ui` | `dsh.client` 构建链、设置卡片、分组控件、Embedding 测试/更新/调试/存储 UI、i18n、视觉验收 | 2（依赖后端 API 与配置字段） |
| 会话运行态浮窗 | `12-31-dsh-runtime-pill` | composer dock 胶囊、展开浮层、Freeze/临时预设、实时刷新与错误恢复 | 3（依赖后端状态/控制 API；可与 2 并行开发，集成在 2 之后） |

父任务负责：源需求、共享设计（设置项清单、UI 方案、API/兼容约定）、跨子任务验收与最终集成检查；不单独作为实现目标。

## 跨子任务验收标准

- [ ] 在 DSH Web/Desktop 插件详情页能看到完整分组设置卡片，修改并保存后刷新页面/重开面板能读回；`configForms` 不可用时降级为只读并说明原因。
- [ ] 设置项覆盖规划清单中的全部字段（含新增 debug/update/ui），有标签、说明、范围校验；普通用户首屏只需关注核心项，专家项可折叠。
- [ ] "测试连接"能在本地 mock 或真实 OpenAI 兼容服务上返回延迟与维度；错误分类清晰；任何响应/日志都不出现明文 API Key。
- [ ] "检查更新"能查询 npm dist-tag 并正确比对版本；离线/超时显示可恢复错误且不阻塞页面；通道切换持久化。
- [ ] debug 开关打开后产生有效的 JSONL 记录且可轮转；关闭时零写入；密钥脱敏测试通过；设置页可查看路径/大小/最近记录并清空。
- [ ] 会话输入区出现状态胶囊，数值与 `windowSnapshot` 一致；展开浮层可见分层/缓存/统计/Core Memory；Freeze 后该会话不再触发压缩/卸载并可恢复；临时预设只影响当前会话。
- [ ] 窄屏/长文本/只读/加载/失败状态下无横向溢出、重叠或裁切；键盘焦点可见，Esc 关闭浮层并归还焦点。
- [ ] `pnpm check` 通过；客户端构建与类型检查通过；`@core-attention/core`、`@core-attention/runtime` 的依赖中无 React/浏览器包。

## 已确认决策（2026-12-31）

1. **预设范围**：确定 `tight` / `fusion` / `long` / `ultra` 四种模式；Core Memory 按 4/8/16/32K 递增，HEAVY/MID 收敛、Work 增大（数值见 R1a）；`observeOnly` 为独立只观察开关；`auto` 暂缓。
2. **更新检查**：默认开启每日低频自动检查；发现更新后必须由用户手动点击确认下载/更新（跳转 DSH 插件页的更新确认流程）。
3. **设置承载**：采用行级配置页 `plugins.row.config`（key `@core-attention/dsh#core-attention-compaction`），不单独做 Bundle 卡片；长期维护性更好（独立页面、直接拿到该行 `form`、天然支持未来多行）。
4. **配置生效**：尽量热重载（Host 监听配置更新并 reconfigure orchestrator）；只有确实无法热更新的字段才提示需要完整重载插件，并在 UI 说明字段与原因。
5. **Debug 交互**：开关打开后展开 debug 设置面板；默认 `summary` 只记元数据；`verbose` 记录更多调查数据；正文摘要 `includeContent` 默认关闭并单独提示。
6. **设置页复杂度**：按功能拆为「基础设置 / 召回增强 / 审计与调试」三个 Tab；提供「简单模式（默认）/ 高级模式」切换，简单模式隐藏高级字段，降低平铺压力；模式偏好存入 `ui.settingsMode`。

## 待确认问题（效果图确认时）

1. 是否接受 R1a 的 4 档预设数值（Core 4/8/16/32K，tight 45K / fusion 90K / long 172K / ultra 245K）？
2. 新版 HTML 效果图（Tab + 简单/高级模式 + 新预设数值，`prototype/settings.html` / `pill.html`）是否确认，或需要调整布局/分组/默认可见项？

## Notes

- 提案中的 `long`/`ultra`/`auto` 与知识库治理与当前代码不一致，已在 `research/dsh-ui-reference.md` 记录依据。
- 完整设置项清单、UI 方案、API 契约见父任务 `design.md` 与各子任务文档。
