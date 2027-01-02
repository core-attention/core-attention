# 修复 recall 注入自反馈与预算压缩失配

## Goal

修复 Channel-1 recall 将自身注入消息当作最新用户 query 的自反馈循环（每步重复注入、块体指数增长），给 top hit 渲染加上限、过滤仍在 surface 的命中，并把 recall 注入块从不可压缩的 `tier/LIGHT` 改为可降级的 `work` 记账；同时保证超预算时压缩规划有收敛路径，补齐回归测试。

## Background / 已确认事实

- 复现日志（session-50733bea）：54 个 pressure step 中 53 次 recall 注入；49 次 query 是上一条注入块本身；注入字符 3,868 → 18,954，累计 474,582 字符（≈118K tokens）；最终窗口 LIGHT 节点 53 个 / 119,089 tokens，占 233,311 总 tokens 的 52%。
- 调用链：`packages/runtime/src/orchestrator.ts:705` 每步 `handlePressure` 调 `_injectRecallBlock`（`:997`）→ 注入块以 `compactCheckpointSource('core-attention-recall')` 追加为 `user/message`（`packages/adapter-dsh/src/dsh-port.ts:97-103`、`packages/adapter-dsh/src/dsh-log-port.ts:61`）→ `_latestUserQuery`（`orchestrator.ts:1066`）取最后一条 `user/message`，未区分注入 → 下一次把注入块当用户提问；query/signature 变化使门控失效；`renderRecallBlock` 对第一 hit 无条件保留（`packages/core/src/recall-block.ts:54`）导致嵌套增长。
- 分类：`packages/adapter-dsh/src/dsh-port.ts:58-67` 把 compact-checkpoint 消息默认归为 `kind:'tier', tier: tierOfText(text) ?? 'LIGHT'`；`long` preset `light: 0`（`packages/core/src/settings.ts:57-59`），`planNextTransition` 跳过 LIGHT merge（`packages/core/src/pyramid.ts:155`）→ 注入块不可压缩却计入 cap。
- 超预算：第 37 步越过 cap 172,032；第 31–51 步 `decline/no-transition`（`guards.stopLineTokens=131072` 使 emergency 提前放行，但 work 未超 106,496 且 LIGHT 不可合并 → 规划器返回 null）；第 52 步起 demote 每次只缩 4.8K–7K (< 10% × ~220K) → `saturated` 隔步放行，追不上增长，最终 233,311 / 172,032。

## Requirements

- **R1.1** 区分注入消息与真实用户消息（`CanonicalEvent.injected` 或等价标记），`_latestUserQuery` 只认真实用户消息。
- **R1.2** 日志索引/召回排除注入块；surface 命中过滤（`hit.doc.seq ∈ 当前 surface` 的过滤掉）；过滤后无命中不注入。
- **R1.3** `renderRecallBlock` 对 top hit 也施加 `maxBlockTokens` 上限（截断），总注入有界。
- **R1.4** 相同真实用户消息且无 transition 时不重复注入；首次未发生 compression/offload 时（命中都在 surface）不注入。
- **R2.1** recall 注入块分类为 `kind:'work', type:'recall'`（不再作为 LIGHT tier 死重），可参与 demote 与 work 预算。
- **R2.2** 超预算且 `planNextTransition` 为 null 时提供兜底降级路径（`planOverBudgetDemote`），保证有 work 可缩时能收敛；decision/debug 可诊断。
- **R2.3** 对 `0 < stopLineTokens < windowCap(plan)` 的配置给出诊断 warning（不改变行为语义）。
- **R2.4** 回归测试覆盖上述场景，`pnpm check` 全绿；保持 DSH 0.3/0.4 兼容。

## Acceptance Criteria

- [ ] 构造/回放 DSH 语义日志：注入消息存在时，下一次 step 的 `_latestUserQuery` 不会选中它；连续多 step 不产生重复/链式注入。
- [ ] 命中仍在当前 surface 内时不注入；过滤后无命中时无注入；单次注入 token 估算 ≤ `maxBlockTokens` 上限（含 top hit 截断）。
- [ ] recall 注入块的 surface 分类为 `work/recall`；`long` preset（`light:0`）下可被 demote 压低，窗口不再因注入块持续膨胀。
- [ ] 超预算且 legacy 规划为 null 时触发兜底 demote，决策日志给出明确原因。
- [ ] 所有新增/调整逻辑有单测；`pnpm build && pnpm test`（或 `pnpm check`）通过。

## Out of Scope

- 任务计划/章节/小节与语义边界压缩（属于子任务 `01-02-section-aware-compaction`）。
- 不修改 DSH 应用与用户 profile 配置；不做 UI 改动。
- 不照搬 dsh-live-compact 的经济模型/独立归档树。

## Notes

- 依赖：无（本任务先于 `01-02-section-aware-compaction`）。
- 参考研究：`.phronia/tasks/01-02-dynamic-section-compaction/research/dsh-live-compact-analysis.md`（其中 `archiveMisses` 阻尼、防摘要再摘要等思路仅作背景）。
