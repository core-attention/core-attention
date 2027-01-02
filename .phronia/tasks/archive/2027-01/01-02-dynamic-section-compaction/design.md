# Design：recall 修复与任务分段感知的动态压缩

## 1. 目标与总体思路

两条主线：

1. **止血（R1/R2）**：切断 Channel-1 recall 自反馈环；让注入块按可压缩的 `work` 记账；保证超预算时规划器一定有收敛路径。
2. **语义化压缩（R3/R4）**：引入结构化任务计划（主线 → 章节 → 小节）、完成边界与 outcome 摘要；压缩仍由 token 压力按需触发（方案 A），但选择压缩单元时优先已完成的大章节整体，其次已完成小节；进行中小节非紧急不切割；紧急/超预算可回退到普通切片。

原则：

- 分层不变：策略纯函数放 `packages/core`，会话状态与编排放 `packages/runtime`，DSH 绑定放 `packages/adapter-dsh`。
- 所有新能力 fail-open：没有计划、工具未调用、时间线不合法、日志损坏时退回现有 token 压力压缩。
- 不新增外部依赖；不改变对 DSH 0.3/0.4 的兼容承诺。
- 参考 `dsh-live-compact` 的“完成单元校验 / 未完成计划保护 / 防摘要再摘要”思想，不照搬其经济模型、独立归档树和工具折叠闭环。

---

## 2. R1/R2：recall 与预算修复（子任务 1）

### 2.1 数据契约：区分注入消息

- `CanonicalEvent`（`packages/core/src/protocol.ts`）增加可选字段：
  ```ts
  /** True when this log event was injected by the plugin/host as a checkpoint/recall note, not authored by the user. */
  injected?: boolean
  ```
- `DshSessionLogPort.eventAt`（`packages/adapter-dsh/src/dsh-log-port.ts`）：
  - 从 DSH event 的 `message.source` 识别 `isCompactCheckpointSource(source)` 或 `source` 中 `compactionId === 'core-attention-recall'`/`kind === 'compact-checkpoint'`，设置 `injected: true`。
  - 只读字段，不影响现有 `kind`/`text` 翻译（保持 `user/message` 以兼容依赖）。
- `LogIndex`（`packages/runtime/src/log-index.ts`）：索引时跳过 `injected === true` 的事件（注入块不是知识来源，避免被召回形成反馈），也跳过 recall 块文本前缀（双保险）。

### 2.2 `_latestUserQuery` 自反馈修复

- `orchestrator.ts:_latestUserQuery` 跳过 `event.injected === true`，只认真实用户消息。
- `_recallTriggers` 继续以 `(userSeq, transitionCount)` 去重：同一真实用户消息且无 transition 时不再触发。

### 2.3 surface 命中过滤与触发条件

- `_injectRecallBlock` 在检索前/后拿当前 surface seq 集合（`host.classifySurface().map(n => n.seq)`），过滤掉 `hit.doc.seq ∈ surface` 的命中：仍原样在窗口里的内容不给 recall 机会重复注入（同时实现“尚无 compaction/offload 时不注入”：初始 step 的命中都在 surface）。
- 过滤后无命中 → 不注入、不更新 signature。
- `searchAsync` 仍用 `k*4` 召回后过滤；可增加一个小上限（最多重试/取前 injectTopK 个有效命中）。

### 2.4 渲染上限

- `renderRecallBlock`（`packages/core/src/recall-block.ts`）：
  - 对第一个 hit 也执行 `maxTokens` 约束：超出时截断文本并加 `…[truncated]`，或若连最小片段都放不下则返回空。
  - 保持 untrusted 框架、hash 行、结尾标记结构不变。
  - 单块注入的 token 数必须 ≤ `maxBlockTokens`（±框架字符），杜绝嵌套指数增长。

### 2.5 注入块分类修正

- `classifyDshSurface`（`packages/adapter-dsh/src/dsh-port.ts:58-67`）：compact-checkpoint 消息中识别 recall 块（`isRecallBlockText(text)` 新工具，匹配 `[RECALLED CONTEXT — auto-injected`），分类为：
  ```ts
  { kind: 'work', tier: null, type: 'recall', hasProtectedReasoning }
  ```
  而不是 `kind: 'tier', tier: 'LIGHT'`。
- 效果：计入 work 可被 demote；不会被 `planNextTransition` 的 `light <= 0` 逻辑跳过；不再形成 52% 窗口的死重。
- 真正的 DSH 摘要/checkpoint 仍按原逻辑归 tier（`tierOfText(text) ?? 'LIGHT'`）。

### 2.6 超预算收敛保障

- `handlePressure`：当 `accounted > cap` 且 `planNextTransition` 返回 null 时，增加**兜底降级**（纯函数 `planOverBudgetDemote` 放在 `packages/core/src/pyramid.ts`）：
  - 条件：`accounted > cap`，存在最早的 work 段（>= `minViableShadowTokens`），`isBalancedBefore/After` 允许。
  - 行为：对最老的可平衡 work 段发起一次 `demote`（目标 tier 同 `planDemote`：`plan.light > 0 ? 'LIGHT' : 'MID'`），受 guards 约束。
  - 日志/决策记录 `reason: 'over-budget-demote'`（或不新增 reason 而用现有 `demoted`+detail），并 debug `decision` 增加 `work/tier` 细分。
- `guards.stopLineTokens`（本次 131072 < cap 172032）：不改变语义，仅作为 emergency 触发；增加配置告警/诊断说明（当 `0 < stopLineTokens < windowCap(plan)` 时给出 info 级 warning），并在 decision 中体现 emergency 来源。若 `over-budget` 却无法 transition， lama 至少能通过兜底 demote 收敛。
- 饱和逻辑保持：`minShrinkRatio`/`saturated` 按现有规则；兜底 demote 同样记录 shrink，若过小仍会饱和并隔步让路（避免空转）。

### 2.7 测试

- core：`renderRecallBlock` top-hit 超限截断；`recallSignature`/门控不受影响；`planOverBudgetDemote`。
- runtime：构造带 `injected` 的 log，验证 `_latestUserQuery` 跳过注入消息；验证 surface 命中的过滤；验证连续 step 只注入一次（模拟 DSH 会往 log 追加注入消息）；验证不产生指数增长。
- adapter-dsh：`classifyDshSurface` 将 recall 块分类为 work/recall；`DshSessionLogPort` 标记 `injected`。
- conformance：预算收敛场景。

---

## 3. R3/R4：方案 A 计划分段感知压缩（子任务 2）

### 3.1 计划数据模型与工具

- 新类型（`packages/core/src/plan.ts`）：
  ```ts
  export type PlanItemStatus = 'pending' | 'active' | 'done'
  export interface PlanSubtask { title: string; status: PlanItemStatus; outcome?: string }
  export interface PlanChapter { title: string; subtasks: PlanSubtask[] }
  export interface TaskPlan { goal: string; chapters: PlanChapter[] }
  ```
- 校验/限制（`validateTaskPlan`）：
  - `goal` 非空、≤ 200 字符；
  - 1–6 个章节，每章 1–8 个小节；
  - 标题 ≤ 80 字符，outcome ≤ 200 字符；
  - 至多一个 `active` 小节；无 active 时允许；序列化 token 估算 ≤ 约 1024。
  - 非法输入返回结构化错误，工具调用失败不改状态。
- Tool：`update_task_plan`（`packages/adapter-dsh/src/dsh-tools.ts`）：
  - 参数：`{ goal: string; chapters: Array<{ title: string; subtasks: Array<{ title: string; status: 'pending'|'active'|'done'; outcome?: string }> }> }`
  - 描述说明：在非平凡任务开始时调用建立计划；每完成一个小节/章节时更新状态并可给 outcome；保持计划简短。
  - 输出：`{ updated, tokens, chapters, subtasks }` 渲染文本提示当前计划。
  - 每次调用作为 `tool/call` 事件持久化在会话日志中（与 `update_core_memory` 同模式）。

### 3.2 状态重建：`PlanStore`（runtime）

- `packages/runtime/src/plan-store.ts`，仿 `CoreMemoryStore`：
  - `get(log)` 扫描 `tool/call` 中 `name === 'update_task_plan'` 的参数，重建最新 `TaskPlan`；无则 null。可 `forget(sessionId)`。
  - 额外维护**完成边界**：在重建时按 seq 顺序对比前后计划，记录：
    - `chapter completed`：章节从非全 done → 全 done 的时刻，边界 `endSeq = 该 tool/call 事件 seq - 1`（或 host 确认的平衡边界），`startSeq = 该章开始前边界`。
    - `subtask completed`：小节从非 done → done 的时刻，记录该小节 span。
    - `chapter active start`：首个 active/pending 的章节起点，用于保护进行中区域。
  - 边界定义统一为 `SeqRange { start, end }`（闭区间），并标记 `kind: 'chapter'|'subtask'`、`index`、`title`、`outcome`。
  - 由于 plan tool 调用发生在模型一轮末尾，结束于 tool/result；`endSeq` 选择必须由 host 的 `isBalancedBefore/isBalancedAfter` 校验；若无平衡边界，跳过该候选并记 debug。

### 3.3 语义压缩规划（core 纯函数）

- `packages/core/src/pyramid.ts` 新增：
  ```ts
  export interface SemanticUnit {
    kind: 'chapter' | 'section'
    chapterIndex: number
    subtaskIndex?: number
    title: string
    outcome?: string
    startSeq: number
    endSeq: number
  }
  export function planSemanticTransition(
    nodes: ClassifiedNode[], plan: WindowPlan, units: SemanticUnit[],
    balancedBefore, balancedAfter
  ): Transition | null
  ```
- 候选规则：
  1. 只选**已完成**的 unit（chapter: 所有 subtasks done；section: 该 subtask done），且其 `[startSeq,endSeq]` 在 surface nodes 中有节点、并通过 `isBalancedBefore(start)/isBalancedAfter(end)`；同时校验 `evaluateTransitionGuards` 的约束（prefix、retainTail、reasoning 等）在调用方或函数内检查。
  2. 单元粒度：**最大已完成语义单元**——若章节全部小节 done，则只生成/使用整章 unit，其内部已完成小节不再作为候选（避免把已可整章压缩的章节拆散）；否则为其中已完成的小节生成 section unit。不得出现跨章节合并单元。
  3. 顺序：整体 **oldest-first**（渐进式遗忘、聚焦当下）；候选按 `endSeq`（其次 `startSeq`）升序选最早的可压缩单元。同一次压力检查中，已被更早提交覆盖的候选自然失效。
  4. 不包含/不切割**进行中的当前小节**（unit.endSeq 必须早于 active section 的起始 seq）；`overBudget/emergency` 时由调用方允许 fallback。
  5. 质量门槛：复用 `minViableShadowTokens`、工具调用/结果平衡（`isBalanced`）；跳过含 `tier` 节点的 span（防摘要再摘要）与非平衡边界。
  6. 产出 `Transition` 扩展可选字段：
     ```ts
     semantic?: { kind: 'chapter' | 'section'; title: string; outcome?: string; chapterIndex: number; subtaskIndex?: number }
     ```
- `handlePressure` 集成（方案 A）：
  - 继续由现有 `shouldCompact`（预算/紧急/冷却/饱和/turn budget）决定是否压缩；**不由完成事件主动触发**。
  - 允许时：
    1. 若 session 有有效计划与已完成 units：先调 `planSemanticTransition`；命中 → 提交该 transition（并走 guards、`commitSpan`，把 semantic 元数据随 `SpanCommitRequest` 传给 engine）。
    2. 未命中/无计划：回退现有 `planNextTransition`；若 still null 且 `accounted > cap`：走 R2.6 的 `planOverBudgetDemote`（兜底切片，可在 emergency/超预算时包含进行中内容）。
    3. 计划存在且非紧急时：legacy `planNextTransition` 的 demote 范围也应限制在 active section 起点之前（保护进行中小节）；emergency/`accounted > cap` 时放开。可在 `planDemote` 增加可选 `maxEndSeq` 参数。
- 失败安全：`PlanStore` 异常、边界不平衡、guards 拒绝 → 记录 decision 并回退到 legacy 路径；不得抛到宿主。

### 3.4 摘要锚点与 metadata 传递

- `SpanCommitRequest` / `CompactionResult` 相关类型（core protocol）扩展可选 `semantic` 字段。
- `engine._hostFor` 的 `commitSpan` 把 request 存入 `_pending`（已有），并在 `summarize` 中：
  - 若 `pending.semantic` 存在，构造 grounding message（类似 merge anchors），包含：
    - `chapter/section title`、`outcome`；
    - 指示：保留 outcome 中的结论、标识符、路径、阈值、决策/约束；输出以 `[CHAPTER <title>]` / `[SECTION <title>]` 开头（在 `tagTier` 之后或并入 body）。
  - `localFold` 路径同样在 fold 文本前加该标签；若无可折叠内容走 LLM。
- 保持现有 `tagTier(tier, body)` 输出供 `tierOfText` 识别。
- 防“摘要再被摘要”：已完成章节的 semantic span 若已包含 tier 节点，谨慎处理——规划器尽量只选尚未 tier 的工作区；对有 tier 节点的 span，标记 `semantic.title` 仍可，但跳过 generic merge 冲突。可在 `planSemanticTransition` 内验证 span 内 `node.kind === 'work'` 或 `type === 'recall'` 占比/全为 work，否则跳过该候选（避免把旧摘要当工作再压）。

### 3.5 提示词（协议扩展）

- `packages/core/src/prompt-protocol.ts` / `packages/runtime/src/orchestrator.ts:renderProtocol`：
  - 新增 `[TASK PLAN — ...]` 区块（当 `PlanStore.get(log)` 存在时），紧凑渲染：
    ```
    [TASK PLAN — current goal]
    Goal: <goal>
    Chapters:
      1. <title> [done|active|pending]
         - <subtask title> [status] <outcome?>
    ```
  - 上限约 300–512 tokens；省略非当前章节的 outcome 细节；只在计划更新后文本变化（缓存影响局限在协议段）。
  - 协议指示（加入 CONTEXT PROTOCOL 文案）：
    - 非平凡任务动手前先用 `update_task_plan` 写下主线任务与 1–6 章、每章 1–8 个小节；
    - 开始一个小节时标 active，完成时标 done 并给 1–2 行 outcome；
    - 把计划视为工作边界提示，不必为琐碎步骤建计划；
    - 计划缺失时照常工作（系统会自动回退 token 压缩）。
- 工具注册：`engine.ts` 中注册 `update_task_plan`（与 recall 工具同路径，但计划功能默认启用，即使 recall tools 关闭也应注册？为简化：始终注册；或跟随 `this.recallRegistered`？建议独立注册，因为计划不是 recall）。

### 3.6 配置/状态/UI 影响

- 无新外部依赖；`WindowSnapshot` 可后续扩展 current plan 信息（非 MVP 必须）。
- 现有 `window_status` 可作为调试查看；可选加入 plan 摘要（design 保留扩展点，不强制）。
- 兼容：无 `update_task_plan` 调用的会话 → PlanStore 返回 null → 行为与当前完全一致。

### 3.7 参考 dsh-live-compact 的取舍

- 借鉴：完成单元校验（工具对平衡、最小收益）、未完成计划保护（active section 不被普通切片）、独立 metadata 类型防摘要再摘要。
- 不采用：Penro 租金/费率在线估计、独立 shadow 归档树、L3 工具驱动折叠闭环（本仓库无工具控制通道，N/A）。

---

## 4. 子任务边界、依赖与验收

- 子任务 1（`01-02-recall-compaction-fixes`）：R1+R2：完成 2.1–2.7；独立验收（测试 + 复现日志回放/单测）。
- 子任务 2（`01-02-section-aware-compaction`）：R3+R4：完成 3.1–3.7；依赖子任务 1（其预算/分类/测试基线）。
- 父任务：需求归属、接口一致性、跨子任务集成验证与文档更新（CHANGELOG 等）。
- 回滚点：
  - 2.5 分类改动若破坏下游 surface 语义，可先上线 2.1–2.4 并单独回滚 2.5（标志位/小 PR）。
  - 3.x 计划功能完全 fail-open，回滚时移除工具注册与 protocol plan 段即可恢复旧行为。

## 5. 风险与权衡

- **计划 token 与缓存**：Protocol 中的 plan 段每次计划更新变化，缩短其长度、限制更新频率（仅章节/小节状态变化时工具调用）可减少缓存失效；不把整份计划塞进 core memory。
- **模型不合规**：工具调用可能缺失/滞后 → fail-open，边界缺失时退回 token 切分。
- **时间线/边界错位**：注入/工具调用 seq 可能造成非平衡；由 host 的 `isBalancedBefore/After` 验证并跳过不合格候选。
- **章节跨度含旧摘要**：semantic span 若包含 tier 节点可能触发“摘要再摘要”；规划器优先选择纯 work span 或接受现有 compactRegion 语义并记录 metadata。
- **方案 A 的取舍**：完成不会立即减 token；如果长时间不出现 token 压力，窗口保留更多细节（这正是预期），只有压力/紧急时才压缩。
