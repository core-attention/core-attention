# 实现任务计划分段感知的动态压缩触发

## Goal

基于方案 A（边界对齐的按需压缩）实现结构化任务计划（主线任务 → 章节 → 小节）与完成边界/outcome 信号；压缩仍由 token 压力按需触发，但优先选择“已完成的大章节”作为整体压缩单元，其次已完成小节，进行中的小节非紧急不切割；紧急/硬预算时可回退普通切片；无计划时行为与现有一致。

## 前置依赖

- **必须先完成** `.phronia/tasks/01-02-recall-compaction-fixes`（预算/分类/recall 基线）；本任务在其之后实现与验证。

## Background / 已确认事实

- 当前 `handlePressure`（`packages/runtime/src/orchestrator.ts:682`）只按 token 预算/层级规则选 transition：`shouldCompact` → `planNextTransition`（`packages/core/src/pyramid.ts:138`），与任务语义无关。
- 已有扩展点：系统提示协议 `packages/runtime/src/prompt-protocol.ts`；工具注册 `packages/adapter-dsh/src/dsh-tools.ts`（`update_core_memory` 的 tool/call 持久化模式，`CoreMemoryStore` 重建状态）；`engine.ts` 的 `commitSpan`/`summarize` 与 `pending` 传递。
- 研究结论：`dsh-live-compact` 没有任务/章节实现；可借鉴其完成单元校验（`penro-fold.js:143-205`）、未完成 todo 保护（`index.js:1755-1793`）、防摘要再摘要。
- 用户决策：Q1 选 **方案 A（边界对齐的按需压缩）**；并强调**尽量优先压缩大章节**（同章内小节相互关联）。

## Requirements

- **R3.1 计划模型**：主线 `goal` + 章节 `chapters[]` + 小节 `subtasks[]`（状态 `pending|active|done`，可带 `outcome`）；有长度/数量上限校验。
- **R3.2 计划工具与持久化**：新增 `update_task_plan` 工具；调用记录在会话日志中，`PlanStore` 可从日志重建最新计划与完成边界（时序可回放）。
- **R3.3 协议提示词**：要求 AI 在动手前命名主线任务、拆解章节/小节，完成时更新状态并附 1–2 行 outcome；协议中渲染紧凑 `[TASK PLAN]` 区块（有界 token）。
- **R3.4 边界对齐的按需压缩**：小节完成只生成边界/outcome 信号；压缩仍由 token 压力/紧急条件触发（不完成即压）。
- **R3.5 顺序与粒度**：整体 **oldest-first**（渐进式遗忘、聚焦当下）；单元取“最大已完成语义单元”——整章完成时整章一体压缩（不拆小节），否则取已完成小节；不跨章节合并；进行中小节非紧急不切割。
- **R3.6 回退**：无计划/边界不平衡/无可用已完成单元 → 回退 legacy `planNextTransition`；超预算/紧急且无已完成单元 → 回退普通切片（可含进行中内容）。
- **R3.7 摘要锚点**：压缩时把章节/小节标题与 outcome 传给摘要生成（localFold 与 LLM 路径），输出保留 tier 标签与语义标题，保留关键事实。
- **R3.8 fail-open 与测试**：所有新逻辑异常/缺失不得破坏压缩主流程；覆盖章节优先、进行中保护、回退与无计划兼容的测试。

## Acceptance Criteria

- [ ] 模拟会话中调用 `update_task_plan` 建立“主线 → 2 章 → 每章 2–3 小节”，`PlanStore` 能重建计划并记录章节/小节完成边界。
- [ ] 小节标记 done 本身不触发压缩、不改变窗口 token；token 压力到来且第一章完成时，优先以整章为单元压缩（输出含章节标题/outcome），进行中的第二章不被切割。
- [ ] 仅有已完成小节、无完整章节时，压缩已完成小节；不选进行中小节。
- [ ] 超预算/紧急且无已完成语义单元时回退普通切片，不发生溢出死锁。
- [ ] 无任何计划工具调用时，行为与 `01-02-recall-compaction-fixes` 完成后完全一致。
- [ ] 协议文本/工具参数有边界校验与 token 上限测试；`pnpm check` 通过。

## Out of Scope

- recall 注入自反馈与预算修复（子任务 1）。
- UI 展示/可编辑计划面板（可作为后续迭代；数据已持久化可重建）。
- dsh-live-compact 的经济模型/独立归档树/工具折叠闭环。

## Notes

- 恢复/重建完全依赖 append-only 会话日志中的 `update_task_plan` tool/call 事件，不新增外部存储。
- 参考研究：`.phronia/tasks/01-02-dynamic-section-compaction/research/dsh-live-compact-analysis.md`。
