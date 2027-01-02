# Implement：recall 修复与任务分段感知的动态压缩

执行顺序：子任务 1 先完成并验证；子任务 2 在其基线上实现。两份子任务 artifact 各自维护细节清单，本文件为父任务级总览与集成验收。

## 阶段 0：准备

- [ ] 读上下文：`.phronia/tasks/01-02-dynamic-section-compaction/research/dsh-live-compact-analysis.md`、`prd.md`、`design.md`，以及各包现有测试。
- [ ] 确认工作树干净、当前分支与基线测试：`pnpm test`（或 `pnpm check`）现状记录。
- [ ] 创建子任务实现分支/工作区（按 Phronia 流程 `task.py start` 后执行）。

## 阶段 1：子任务 1 `01-02-recall-compaction-fixes`（R1+R2）

顺序：

1. **数据契约**：`packages/core/src/protocol.ts` 增加 `injected?`；`DshSessionLogPort.eventAt` 识别 compact-checkpoint/recall 注入并置 `injected=true`。
2. **反自反馈**：`orchestrator._latestUserQuery` 跳过 injected；`LogIndex` 跳过 injected/recall 块；`_injectRecallBlock` 过滤 surface 命中，过滤后空则不注入。
3. **渲染上限**：`core/recall-block.ts` `renderRecallBlock` 对 top hit 也限 `maxBlockTokens`（截断/丢弃策略）。
4. **分类修复**：`adapter-dsh/src/dsh-port.ts` `classifyDshSurface` 将 recall 块归为 `kind:'work', type:'recall'`；新增 `isRecallBlockText` 工具并可复用于 runtime。
5. **超预算收敛**：`core/pyramid.ts` `planOverBudgetDemote`；`orchestrator.handlePressure` 在 `accounted > cap && !transition` 时兜底调用；decision/debug 记录原因。
6. **诊断**：`settings.ts` 对 `0 < stopLineTokens < windowCap(plan)` 产出 info warning（不改变行为）；核对 `saturated`/`minShrinkRatio` 在兜底下的表现。
7. **测试**：
   - core：`recall-block.test.mjs`（top hit 截断）、`core.test.mjs`（over-budget demote）。
   - runtime：`runtime.test.mjs` / `orchestrator-features.test.mjs`（injected 查询跳过、surface 命中过滤、连续 step 注入次数、单块上限）。
   - adapter-dsh：`session-surface.test.mjs` / `adapter.test.mjs`（recall 块分类、injected 标记）。
   - conformance（如适用）。
8. **验证**：`pnpm build && pnpm test`（或 `pnpm check`）；用 session-50733bea 的日志特征构造回放断言（53 次 → 只随真实用户消息/压缩事件触发，单块 ≤ maxBlockTokens）。

回滚点：
- 步骤 4 分类改动单独提交；若下游 surface/guard 受影响可单独回滚该步骤。
- 步骤 5 兜底 demote 单独提交并带独立测试。

## 阶段 2：子任务 2 `01-02-section-aware-compaction`（R3+R4）

前置：子任务 1 已合入/验证。

顺序：

1. **core 计划模型**（`packages/core/src/plan.ts`）：`TaskPlan`/`PlanChapter`/`PlanSubtask`、`validateTaskPlan`、紧凑渲染函数、纯函数测试。
2. **PlanStore**（`packages/runtime/src/plan-store.ts`）：从日志 `update_task_plan` tool/call 重建计划与完成边界（chapter/subtask spans），`forget` 清理；单测（含非法/缺失/乱序）。
3. **工具**（`adapter-dsh/src/dsh-tools.ts` + `engine.ts` 注册）：`update_task_plan`，参数校验、结果渲染、debug 事件；持久化为 tool call。
4. **协议提示词**（`prompt-protocol.ts` + `orchestrator.renderProtocol`）：加入计划指引与 `[TASK PLAN]` 紧凑区块（有界 token）；详单测快照/长度上限。
5. **语义规划**（`core/pyramid.ts`）：`planSemanticTransition`（优先级：已完成整章 > 已完成小节；oldest-first；跳过含 tier 节点/不平衡/进行中区域的候选）；`Transition.semantic` 元数据；单测覆盖章节优先、进行中保护、不平衡跳过、无计划回退。
6. **编排集成**（`runtime/orchestrator.ts`）：
   - 在 `handlePressure` 允许后先尝试 semantic transition，再 legacy `planNextTransition`，最后 `planOverBudgetDemote` 兜底；
   - 非紧急时 legacy `planDemote` 限制在 active section 起点前；
   - debug/decision 记录 semantic 选择；
   - 失败回退（异常捕获 fail-open）。
7. **摘要锚点**（`core/protocol.ts` 类型扩展、`engine.ts` `summarize`/`tryLocalFold`）：注入章节/小节标题 + outcome grounding；输出保留 tier 标签与章节标签；测试覆盖 `localFold` 与 LLM 路径（mock）。
8. **端到端测试**：构造“主线 → 2 章 → 每章 2–3 小节”的模拟日志，验证：
   - 小节完成不改变 token、不立即压缩；
   - 压力到来且第 1 章完成 → 优先整章压缩（若第 2 章进行中，不被切割）；
   - 仅小节完成、无完整章节 → 压缩已完成小节，不碰进行中小节；
   - 超预算/紧急且无已完成单元 → 回退切片；
   - 无计划 → 与原行为一致。
9. **验证**：`pnpm check`；真实 DSH 临时 profile 冒烟（或等价模拟）。

回滚点：
- 计划功能全部 fail-open；必要时先移除 `update_task_plan` 注册与 protocol plan 段即可回到旧行为。
- 语义规划与 legacy 规划分函数，便于单独关掉/回退。

## 阶段 3：父任务集成与收尾

- [ ] 两子任务均完成且各自验收通过；合并后运行 `pnpm check`。
- [ ] 对照 `prd.md` 的 Cross-child Acceptance 逐条验证并记录结果。
- [ ] 更新 `CHANGELOG.md`（recall 修复、计划分段压缩）与相关 README/docs。
- [ ] 按 Phronia 流程更新 spec / journal，提交变更（用户确认后）。

## 验证命令

```bash
pnpm build
pnpm test
# 或一次性
pnpm check
```

## Review Gates

- Gate A（子任务 1 完成后）：复现日志语义验证 + 全测试通过 → 才进入子任务 2。
- Gate B（子任务 2 完成后）：计划/分段行为单测与端到端模拟全部通过，fail-open 验证通过。
- Gate C（父任务集成）：跨子任务验收 + `pnpm check` 绿。
