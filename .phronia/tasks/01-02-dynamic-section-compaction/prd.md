# 修复 recall 注入循环并实现任务分段感知的动态压缩触发

## Goal

修复 Channel-1 recall 自反馈导致每步重复注入、注入块无法压缩并挤占预算的问题；参考 `dsh-live-compact` 的压缩逻辑，设计并实现“任务规划/分段感知”的动态摘要与压缩触发机制：让 agent 在动手前先命名当前主线任务并拆解章节/小节，在章节与小节完成时触发或对齐压缩，使压缩决策更智能、尽量在一个小任务完成后再压缩，同时保留超预算/紧急情况下的硬性回退。

## Background：已确认事实

### F1. Channel-1 recall 注入存在自反馈循环（session-50733bea-41ca-4df3-bdbd-f5a577130d09）

- 54 个 pressure step 中发生 **53 次 recall 注入**（几乎每个 step 一次），其中 49 次的查询内容就是上一条注入的 `[RECALLED CONTEXT — auto-injected ...]` 块本身。
- 单次注入从 3,868 字符增长到 18,954 字符，累计 474,582 字符 ≈ 118K tokens；最终窗口的 LIGHT 节点为 53 个、119,089 tokens（占 233,311 总 tokens 的 52%），全部是注入块。
- 调用链：
  - `packages/runtime/src/orchestrator.ts:705` 每步 `handlePressure` 调 `_injectRecallBlock`（`:997`）。
  - 注入块经 `compactCheckpointSource('core-attention-recall')` 追加成 `user/message`（`packages/adapter-dsh/src/dsh-port.ts:97-103`、`packages/adapter-dsh/src/dsh-log-port.ts:61`）。
  - `_latestUserQuery`（`orchestrator.ts:1066`）只取最后一条 `user/message`，而 `DshSessionLogPort.eventAt` 不区分注入消息与真实用户消息，于是把上一条注入块当成新的用户提问。
  - query 变化使 `prev.userSeq` 判定失效、signature 变化使 `shouldWriteRecallBlock` 通过门控（`packages/core/src/recall-block.ts:69`），再次注入。
  - `renderRecallBlock` 对第一个 hit 无条件保留，即使超过 `maxBlockTokens` 1024（`recall-block.ts:54`），嵌套的 recall 块越滚越大。
- 设计意图（`CHANGELOG.md:56`）为只在新的真实用户消息或 compaction/offload 之后刷新，并做 signature 门控；现有单测（`packages/runtime/tests/runtime.test.mjs` 中 "skips redundant per-step Channel-1 recall..."）的 mock `injectRecallBlock` 不往 log 追加消息，覆盖不到 DSH 下的反馈环。
- DSH 轨迹中显示的 `上下文注入 · compact-checkpoint` 即本插件上述 recall 注入；不是 Phronia 的 system-reminder 注入。

### F2. 超预算不压缩的根因（同一会话）

- 第 37 步 total 越过 cap 172,032；第 31–51 步决策均为 `decline/no-transition`，第 52 步才首次 `commit/demoted`；最终 233,311 / 172,032（超 36%）。
- 配置：preset `long`（`coreMemory 16384, heavy 32768, mid 16384, light 0, work 106496`，`packages/core/src/settings.ts:57-59`），`guards.stopLineTokens=131072`（低于 cap 172,032）。
- `planNextTransition`（`packages/core/src/pyramid.ts:138`）在 work ≤ work 预算（106,496）时无法 `planDemote`；而注入块被 `classifyDshSurface`（`packages/adapter-dsh/src/dsh-port.ts:58-67`）归为 `kind: 'tier', tier:'LIGHT'`（`tierOfText(text) ?? 'LIGHT'`），`planNextTransition` 在 `plan.light <= 0` 时跳过 LIGHT merge（`pyramid.ts:155`），因此这些块永远不可压缩却持续计入 cap。
- work 超预算后 demote 每次只缩 4.8K–7K tokens，低于 `minShrinkRatio`（10% × ~220K ≈ 22K）→ `saturated=true`（`packages/core/src/session-window.ts:124-133`），隔步 `decline/saturated`，追不上每步新增的注入量。

### F3. 当前压缩触发不具备任务语义

- 触发条件只基于 token 压力/层级合并（`handlePressure` → `shouldCompact` → `planNextTransition`），与“当前在做什么任务、某个小节是否完成”无关。
- 已有可复用机制：`CONTEXT PROTOCOL` 系统提示词（`packages/runtime/src/prompt-protocol.ts`）、`update_core_memory` 粘性记忆与工具注册（`packages/runtime/src/core-memory.ts`、`packages/adapter-dsh/src/dsh-tools.ts`）、tier 合并/降级与 `compactRegion`（`packages/adapter-dsh/src/engine.ts`）。
- 尚无任务计划/章节/小节结构，也没有“小节完成时触发摘要或压缩”的机制。

## Requirements（初稿，待需求收敛）

### R1. 修复 recall 注入自反馈与重复注入

- R1.1 注入消息必须能与真实用户消息区分；`_latestUserQuery` 只接受真实用户消息（排除本插件/compact-checkpoint 注入）。
- R1.2 每个真实用户消息或压缩/卸载后至多注入一次；相同 query/signature 不重复注入。
- R1.3 recall 渲染必须对 top hit 也施加 `maxBlockTokens` 上限，防止单块无限增长。
- R1.4 recall 命中若仍原样存在于当前 surface 窗口，不应重复注入（或在尚未发生任何 compaction/offload 时跳过）。
- R1.5 为上述行为补回归测试，覆盖 DSH 注入消息进入 log 后不会成为下一次 query 的场景。

### R2. 修复预算/压缩策略失配

- R2.1 recall 注入块不应按不可合并的 `LIGHT` 摘要节点记账（且 `light:0` 时 LIGHT 节点不可参与 merge）；应归入可压缩类别或可在下次注入时替换旧块等。
- R2.2 超预算且规划器无合法 transition 时，不得无限空转：需有明确决策与可收敛路径（或明确告警/日志原因）。
- R2.3 确认 `guards.stopLineTokens`（131072）与 preset cap（172032）的关系和语义，避免提前进入 emergency 却无 transition 可做。
- R2.4 为上述行为补回归测试。

### R3. 任务分段感知的动态摘要与压缩触发（方案 A 已确认）

- R3.1 新增结构化任务计划：记录主线任务命名与章节/小节两级拆解及状态（pending/active/done）；计划通过显式工具调用写入并持久化在会话日志中，可由日志重建。
- R3.2 协议提示词要求 agent 在动手前命名当前主线任务并拆解章节/小节，在完成小节/章节时更新状态并可附 1–2 行 outcome；缺失或不合规时 fail-open 回退到现有 token 压力压缩。
- R3.3 触发模型：**方案 A — 边界对齐的按需压缩**。小节完成只产生完成边界/摘要信号，不立即压缩；压缩仍在 token 压力/紧急条件命中时执行。
- R3.4 优先级与顺序：整体遵循 **oldest-first（渐进式遗忘，聚焦当下）**。候选单元按完成/起始顺序由旧到新处理；单元粒度取**最大已完成语义单元**——章节内全部小节完成时，该章整章作为一个单元整体压缩（不再拆成小节）；否则只取其中已完成的小节。进行中的小节保持 verbatim，不在非紧急时切割。
- R3.5 硬性回退：当超预算/紧急且无已完成语义单元可用时，允许回退到普通 work 切片（含进行中内容）以保证不溢出。
- R3.6 摘要需携带章节/小节标题与 outcome 作为锚点，保持标识符、路径、阈值、决策/约束等事实；不破坏现有 tier 标签与日志检索。
- R3.7 参考 dsh-live-compact 的完成单元校验（工具调用/结果平衡、收益下限）与未完成计划保护思路。

### R4. 参考 dsh-live-compact（研究已完成）

- 研究文档：`.phronia/tasks/01-02-dynamic-section-compaction/research/dsh-live-compact-analysis.md`。
- 结论：`dsh-live-compact` v1.4.4 **没有**任务命名/章节/小节实现（`docs/next-version-plan.md` 仅有未实现的 `spine-intent:v1` RFC）；分段是机械结构单位（group/range，以用户轮次 + 系统消息为界）。需求 R3 仍是新增能力，可借鉴其机制：
  1. 完成单元的结构化定义（`penro-fold.js:143-205`）：complete 且工具调用/结果成对平衡才可折叠，且至少节省 256 token 且占原段 ≥1%。
  2. `todo_write` 保护未完成计划（`index.js:1755-1793`、`penro-fold.js:1573`）：存在未完成 todo 时 L2 小切跳过、L3 折叠拒绝。
  3. 单次授权窗口 grant（`penro-fold.js:1155-1180`）：只允许操作列出的 ID、一次有效、新用户/系统消息或内容变化即失效、提交前复核快照。
  4. 防“摘要再被摘要”：checkpoint 用独立类型（`spine-checkpoint`）而非宿主 `compacted-summary`；无合格摘要则整段保留。
  5. `archiveMisses` 累积反馈：回读归档失败抑制过早折叠（可作为 recall 自反馈的阻尼参考）。
- 不照搬：Penro 的租金/费率/在线 τ 经济模型；L3 “模型调用工具折叠”闭环（本仓库缺工具控制通道）；`shadow.js` 的独立归档树（与“日志即归档”路线重复）。

## Acceptance Criteria（初稿）

- [ ] R1：在复现会话/等价测试中，recall 注入不再以自身注入块为 query；注入次数随真实用户消息/压缩事件而非每个 step 增长；单次注入受 token 上限约束。
- [ ] R2：注入块不因 `light:0` 成为不可压缩死重；超预算场景下决策可收敛或能给出明确的不可压缩原因。
- [ ] R3：按方案 A 实现计划/分段结构与边界对齐压缩：小节完成点只产生边界/摘要信号；token 压力时才压缩，且优先整章压缩已完成大章节，其次已完成小节；进行中小节在非紧急时不被切割；紧急/超预算可回退普通切片；计划缺失时行为与现有一致。单测覆盖以上场景。
- [ ] R4：研究结论落盘并被 `design.md` 引用；`pnpm check` 通过。
- [ ] 不破坏现有测试与 DSH 0.3/0.4 兼容性承诺。

## Out of Scope（初稿）

- 不修改 DSH 桌面应用安装包与用户 `~/.dsh/profiles/**` 配置（验证优先临时 profile/会话）。
- 不引入外部服务依赖（保持零外部运行时依赖；如需 LLM 摘要仅走既有宿主能力）。
- `dsh-live-compact` 项目本身的改造。

## Key Decisions

- Q1（触发模型）已由用户选择 **方案 A：边界对齐的按需压缩**（拒绝 B 完成即压 / C 只记录不触发）。
- 用户补充：压缩时尽量**优先压缩大章节**（整章作为单位），因为一个章节内部的小任务之间可能相互关联。

## Child Tasks（父任务只做需求归属、任务图与集成验收）

1. `.phronia/tasks/01-02-recall-compaction-fixes` — R1 + R2（recall 自反馈/命中过滤/渲染上限、recall 块分类与预算收敛、回归测试）。**先完成**。
2. `.phronia/tasks/01-02-section-aware-compaction` — R3 + R4（计划/章节/小节结构、工具与协议提示词、语义边界优先的按需压缩、章节优先与回退、测试）。**依赖 1 完成**。

## Cross-child Acceptance

- [ ] 两个子任务的验收均通过，且子任务 2 在子任务 1 修复后的预算/账目上实现语义压缩。
- [ ] 合并后 `pnpm check`（build + 各包 node --test）全绿。
- [ ] 端到端模拟/日志回放验证：recall 不再每步自注入；窗口不再因注入块越界；存在计划时超预算压缩优先选择已完成章节。

## Open Questions

（无阻塞问题。）
