# Design：任务计划分段感知的动态压缩触发

## 1. 计划模型（core，纯函数）

`packages/core/src/plan.ts`：

```ts
export type PlanItemStatus = 'pending' | 'active' | 'done'
export interface PlanSubtask { title: string; status: PlanItemStatus; outcome?: string }
export interface PlanChapter { title: string; subtasks: PlanSubtask[] }
export interface TaskPlan { goal: string; chapters: PlanChapter[] }
```

- `validateTaskPlan(input): { ok: true; plan: TaskPlan } | { ok: false; reason: string }`：
  - `goal` 非空、≤200 字符；章节 1–6 个；每章小节 1–8 个；标题 ≤80 字符；outcome ≤200 字符；
  - 同时最多一个 `active` 小节（或允许无 active）；
  - 估算序列化 token ≤ ~1024。
- `renderPlanBlock(plan, maxTokens=512)`：紧凑渲染：
  ```
  [TASK PLAN]
  Goal: <goal>
  1. <chapter title> [done|active|pending]
     - <subtask title> [status] <outcome (仅 done 且短)>
  ```
  超出预算时先省略 outcome 细节。
- 导出 `PLAN_TOOL = 'update_task_plan'` 等常量。

## 2. PlanStore（runtime，仿 CoreMemoryStore）

`packages/runtime/src/plan-store.ts`：

- `get(log: SessionLogPort): PlanState | null`：
  - 顺序扫描 `tool/call` 事件中 `name === PLAN_TOOL` 的 `arguments` JSON；
  - 校验通过则更新 current plan，并对比上一版计算状态转移（以 tool/call 的 `seq` 为时间点）；
  - 产出：
    ```ts
    interface PlanBoundary {
      kind: 'chapter' | 'subtask'
      chapterIndex: number
      subtaskIndex?: number
      title: string
      outcome?: string
      startSeq: number
      endSeq: number
    }
    interface PlanState {
      plan: TaskPlan
      boundaries: PlanBoundary[]   // 已完成单元（chapter 仅当整章全 done）
      activeStartSeq: number | null // 当前进行中小节的起点 seq，用于保护
    }
    ```
  - 边界计算：完成事件发生于 seq N 的 tool/call（结束时工具结果在 N 之后），`endSeq = N - 1`（或由 host `isBalancedAfter` 修正）；`startSeq` 由前一完成/计划创建/激活事件推导；同一小节再次编辑不重复生成边界。
- `forget(sessionId)` 清理；错误输入忽略（fail-open）。

## 3. 工具与注册（adapter-dsh）

- `packages/adapter-dsh/src/dsh-tools.ts` 新增 `updateTaskPlanTool(orchestrator, { onDebug })`：
  - `defineTool({ name: 'update_task_plan', parameters: { goal, chapters: ... }, output, execute, presentCall })`；
  - 参数校验用 core `validateTaskPlan`；返回 `{ updated, tokens, chapters, subtasks }`；
  - `execute` 中 `orchestrator.updateTaskPlan(new DshSessionLogPort(session), args)`（runtime 只校验+记录；状态从日志 `tool/call` 重建，与 `update_core_memory` 一致）。
  - `presentCall`: title `Update task plan (N chapters)`。
- `packages/adapter-dsh/src/engine.ts` 注册该工具（与 recall 工具并列；不依赖 `recall.enabled`）。
- debug 事件记录（`tool` 事件，summary 含 chapters/subtasks 数，无敏感内容）。

## 4. 协议提示词

- `packages/runtime/src/prompt-protocol.ts`：`protocolText(coreMemory, planBlock?)` 增加：
  - 指令段：
    - 非平凡任务开始前，用 `update_task_plan` 命名当前主线任务，拆解 1–6 个章节、每章 1–8 个短小节；
    - 开始一小节标 active；完成一小节标 done 并写 1–2 行 outcome（结果/关键决策/遗留）；
    - 保持计划简短；琐碎任务可不用；
    - 压缩按任务完成边界对齐，计划帮助系统在一个小节完成后才压缩该段。
  - 若存在 `PlanState`，追加 `renderPlanBlock(plan)` 输出。
- `orchestrator.renderProtocol(log)` 读取 `coreMemory` + `planStore.get(log)` 拼接。
- 上限：plan block ~512 tokens；只在计划变化时改变文本（缓存影响限制在协议段）。

## 5. 语义边界规划（core，纯函数）

`packages/core/src/pyramid.ts` 扩展：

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
  balancedBefore, balancedAfter,
): Transition | null
```

选择规则：

1. 只考虑已完成 unit（caller 已从 PlanState.boundaries 映射为 SemanticUnit）。
2. 候选必须：
   - `[startSeq, endSeq]` 在 surface 有节点、token 和 > 0；
   - `balancedBefore(startSeq) && balancedAfter(endSeq)`；
   - span 内节点不含 `kind === 'tier'`（防“摘要再被摘要”，跳过含旧摘要的候选）；
   - 不包含 active section（`activeStartSeq !== null && endSeq >= activeStartSeq` → 跳过）；
   - token 量 ≥ `plan.minViableShadowTokens`；
   - 通过 `evaluateTransitionGuards`（在 orchestrator 调用点复核）。
3. 单元粒度与排序：章节全部小节完成时只使用章 unit（内部小节不再作为独立候选），否则使用其中已完成小节；所有单元按 `endSeq`（其次 `startSeq`）升序 **oldest-first** 选择最早可压缩单元。
4. 目标 tier：`plan.light > 0 ? 'LIGHT' : 'MID'`。
5. 返回 `Transition`（扩展 `semantic?: { kind, chapterIndex, subtaskIndex?, title, outcome? }`, `fromTok`, `fromCount` 等）。

## 6. Orchestrator 集成（方案 A）

`handlePressure`（现有流程不变，只在 allowed 之后选择 transition）：

1. 取 `planState = planStore.get(host.log)`；映射 `completedUnits`。
2. 先尝试 `planSemanticTransition(...)`；有则作为本次 transition。
3. 否则 `planNextTransition(...)`（legacy）；若存在计划且非紧急，legacy `planDemote` 的 span 终点限制在 `activeStartSeq - 1` 之前（`planNextTransition` 可选 `maxEndSeq` 参数；无计划时行为不变）。
4. 若仍 null 且 `accounted > cap`：`planOverBudgetDemote` 兜底（子任务 1 提供）。
5. 若仍 null：`decline/no-transition`（debug 记录 plan 状态/原因）。
6. 事务提交：`commitSpan({ ..., semantic })`；`_pending` 传递；异常捕获 fail-open 回退 legacy。
7. 不因 `update_task_plan` 调用或状态变化主动触发压缩（方案 A）。

边界情况：

- 完成边界不平衡 → 跳过该 unit 并 debug；可回退 legacy。
- 计划更新把已完成小节改回未完成 → 忽略旧边界？以最新计划状态为准，重算边界；实现重放时需对比最终状态决定有效边界。

## 7. 摘要锚点与 metadata

- `packages/core/src/protocol.ts`：`SpanCommitRequest`/`Transition` 扩展 `semantic?`。
- `packages/adapter-dsh/src/engine.ts`：
  - `_hostFor.commitSpan` 把 `request.semantic` 传入 `_pending`（现 `_pending` 存 request）。
  - `summarize`：
    - 若 `pending.semantic`：构造 grounding message（类似 merge anchors）含 `章节/小节标题 + outcome + 保留事实要求`；
    - `localFold` 成功时文本前加 `[CHAPTER <title>]` / `[SECTION <title>]`，再由 `tagTier` 前缀；
    - LLM 摘要结果同样在 body 前加语义标签（在 `tagTier` 之后），保留 outcome。
  - 输出保持 `tierOfText` 可识别（标签在 body 开头或仍在文本中注意不要破坏 `tagTier` 检查：`tierOfText` 用 `text.includes`，所以 body 内标签不影响）。
- `buildMergeFactAnchors` 等现有逻辑不受影响。

## 8. 测试

- `core`：`plan.ts` 校验/渲染（边界、非法、token 上限）；`planSemanticTransition` 排序（章节优先、oldest-first）、active 保护、tier 节点跳过、不平衡跳过、`planNextTransition` maxEndSeq。
- `runtime`：`PlanStore` 重建与边界（多次更新、完成、回退、无效 JSON）；protocol 渲染；`handlePressure` 语义优先与回退顺序（mock host）；无计划兼容。
- `adapter-dsh`：`update_task_plan` 工具注册/执行/校验；engine `summarize` 收到 semantic 元数据（mock BasicCompactionEngine）；localFold 标签。
- 端到端模拟（runtime/conformance）：2 章 × 多小节脚本，按场景断言压缩目标 span 与摘要标签。

## 9. 回滚与兼容

- 所有 plan 逻辑 optional；移除工具注册 + protocol plan 段即可完全回到旧路径。
- 无计划会话与子任务 1 完成后的行为一致（回归测试保证）。
- 保持零外部依赖与 DSH 0.3/0.4 兼容。
