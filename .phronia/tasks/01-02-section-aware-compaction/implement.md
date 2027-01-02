# Implement：任务计划分段感知的动态压缩触发

## 前置

- [ ] 依赖 `01-02-recall-compaction-fixes` 已完成并验证通过（否则预算/分类基线不正确）。
- [ ] 读取 `prd.md`、`design.md` 及父任务 `design.md`、研究文档。

## 实现清单

1. [ ] `packages/core/src/plan.ts`：`TaskPlan` 类型、`validateTaskPlan`、`renderPlanBlock`、`PLAN_TOOL`；导出到 `packages/core/src/index.ts`。
2. [ ] `packages/runtime/src/plan-store.ts`：`PlanStore`（扫描 tool/call 重建计划与边界、activeStartSeq、forget）；导出到 runtime index。
3. [ ] `packages/runtime/src/prompt-protocol.ts` + `orchestrator.ts:renderProtocol`：计划指令文案 + `[TASK PLAN]` 区块渲染（含 token 上限）。
4. [ ] `packages/adapter-dsh/src/dsh-tools.ts`：`update_task_plan` 工具；`engine.ts` 注册（不依赖 recall 开关）；debug 记录。
5. [ ] `packages/runtime/src/orchestrator.ts`：`updateTaskPlan(log, args)` 校验入口（如需显式）；`windowSnapshot` 可选附带 plan 信息（非必须）。
6. [ ] `packages/core/src/pyramid.ts`：
   - `Transition.semantic` 类型；
   - `SemanticUnit`、`planSemanticTransition`（章节优先、oldest-first、active 保护、跳过 tier span/不平衡）；
   - `planNextTransition`/`planDemote` 可选 `maxEndSeq`（非紧急保护进行中小节）。
7. [ ] `packages/runtime/src/orchestrator.ts:handlePressure`：
   - allowed 后先 semantic → legacy → over-budget 兜底；
   - `commitSpan` 传 semantic；
   - fail-open 与 debug/decision 记录；
   - 不在完成事件处主动压缩。
8. [ ] `packages/core/src/protocol.ts`：`SpanCommitRequest.semantic` 类型。
9. [ ] `packages/adapter-dsh/src/engine.ts`：`summarize` 处理 `pending.semantic`（grounding message + 标签），`tryLocalFold` 输出语义标签。
10. [ ] 测试：
    - core：`plan` / `pyramid` 单测（排序、保护、跳过、maxEndSeq）；
    - runtime：`PlanStore`、`handlePressure` 语义优先/回退、无计划兼容、端到端模拟；
    - adapter-dsh：工具注册执行、summarize semantic 元数据；
    - conformance（如适用）。
11. [ ] 文档：协议提示词/README 说明；CHANGELOG。

## 验证命令

```bash
pnpm build
pnpm test
# 或
pnpm check
```

关键断言：
- 小节完成不立即压缩；
- 第一章完成后压力触发 → 整章 span 被压缩、第二章进行中不被切；
- 无完整章节时压已完成小节；
- 紧急/超预算回退普通切片；
- 无计划会话行为与 legacy 一致。

## Review Gates / 回滚点

- Gate A：core/runtime adapter 单测全绿；泛化回归（无计划路径）通过。
- 回滚点 1：工具注册 + protocol plan 段可单独关闭/回退（回到旧行为）。
- 回滚点 2：`planSemanticTransition` 与 `handlePressure` 分支独立提交，可单独回退到 legacy。
- 完成后转入父任务集成验收（`pnpm check`、跨子任务验收、CHANGELOG/spec 更新）。
