# Spec Delta
## Target files
- `.phronia/spec/core/backend/quality-guidelines.md`
- `.phronia/spec/runtime/backend/quality-guidelines.md`
- `.phronia/spec/dsh/backend/quality-guidelines.md`
## Intended changes
- 记录“任务计划分段感知的动态压缩”约定：
  - `TaskPlan`（goal → 1–6 章 → 每章 1–8 小节，至多一个 active）由 `validateTaskPlan` 约束；`update_task_plan` 工具调用写入 append-only log，可作为唯一状态来源重建（`PlanStore`），无外部存储；
  - 完成边界粒度取最大已完成语义单元：整章全 done 时只产出 chapter unit（不拆小节），否则产出已完成 subtask unit；`endSeq = 完成 tool/call seq - 1`，`activeStartSeq` 保护进行中小节；
  - `planSemanticTransition` 必须 **oldest-first**（endSeq→startSeq 升序），跳过含 `tier`/`system` 节点的 span（防摘要再摘要）、跳过 `endSeq >= activeStartSeq`、校验 balancedBefore/After 与 `minViableShadowTokens`；目标 tier 同 `planDemote` 规则；
  - 方案 A：完成事件不主动触发压缩；`handlePressure` 仅在 `shouldCompact` 允许后按 semantic → legacy → over-budget fallback 选择；非紧急时 legacy demote 通过 `maxEndSeq` 限制在 active section 起点前，紧急/超预算放开；
  - 摘要携带 `[CHAPTER <title>]` / `[SECTION <title>]` 标签与 outcome grounding，保留 tier 标签；无计划/异常/guards 拒绝均 fail-open 回退 legacy。
## Rationale
- 让压缩边界与任务语义对齐、尽量在一个任务完成后压缩，同时保持“渐进式遗忘/聚焦当下”的 oldest-first 语义与硬预算下的收敛保障；参考 dsh-live-compact 的完成单元校验与未完成计划保护思路，但不引入其经济模型/归档树/工具折叠闭环。
## Verification
- `pnpm check` 全绿（core 130、runtime 53、cli 7、retriever-hybrid 11、conformance 7、adapter-dsh 67；共 275 tests）。
- 新增 core `plan.test.mjs` / `semantic.test.mjs`、runtime `plan.test.mjs`、adapter-dsh `task-plan.test.mjs`，以及 conformance 端到端“整章压缩 + 活跃章节保护 + 标签”场景。
