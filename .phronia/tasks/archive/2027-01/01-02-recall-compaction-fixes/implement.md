# Implement：recall 注入自反馈与预算压缩失配修复

## 前置

- [ ] 读取：`prd.md`、`design.md`、研究文档 `.phronia/tasks/01-02-dynamic-section-compaction/research/dsh-live-compact-analysis.md`。
- [ ] 记录基线：`pnpm test`（或 `pnpm check`）结果。

## 实现清单

1. [ ] `packages/core/src/protocol.ts`：`CanonicalEvent` 增加 `injected?: boolean`。
2. [ ] `packages/core/src/recall-block.ts`：导出 `isRecallBlockText`；`renderRecallBlock` 对 top hit 限 `maxBlockTokens`（截断）。
3. [ ] `packages/adapter-dsh/src/dsh-log-port.ts`：`eventAt` 对 compact-checkpoint/`core-attention-recall` source 标记 `injected: true`。
4. [ ] `packages/adapter-dsh/src/dsh-port.ts`：`classifyDshSurface` 将 recall 块归为 `kind:'work', type:'recall'`。
5. [ ] `packages/runtime/src/log-index.ts`：索引跳过 `injected`/recall 块。
6. [ ] `packages/runtime/src/orchestrator.ts`：
   - `_latestUserQuery` 跳过 `injected`/recall 文本；
   - `_injectRecallBlock` 过滤 surface 命中，空则跳过；
   - `handlePressure` 在 over-budget 且无常规 transition 时调用 `planOverBudgetDemote`。
7. [ ] `packages/core/src/pyramid.ts`：新增 `planOverBudgetDemote`。
8. [ ] `packages/core/src/settings.ts`：`0 < stopLineTokens < windowCap(plan)` 的 warning。
9. [ ] 测试：core（recall-block / core）、runtime（runtime / orchestrator-features）、adapter-dsh（session-surface / adapter）、conformance（如适用）。
10. [ ] 更新必要文档/变更记录（CHANGELOG 在集成时统一或此处追加）。

## 验证命令

```bash
pnpm build
pnpm test
# 或
pnpm check
```

- 构造/回放断言：模拟日志含注入 user/message 时，连续 step 注入次数不随 step 增长（≤ 真实用户消息/压缩事件数），单块 ≤ `maxBlockTokens`。
- 预算场景：构造 `long`（`light:0`）超预算窗口，验证 classify 后 recall 块计入 work 且能触发 demote/兜底，不出现长期 `no-transition`。

## Review Gates / 回滚点

- Gate A：core + runtime + adapter 单测通过；无现有测试回退。
- 回滚点 1（步骤 4 分类）独立提交，可单独回退。
- 回滚点 2（步骤 6 兜底 / 步骤 7）独立提交，可单独回退。
- 完成后通知父任务，进入 `01-02-section-aware-compaction`。
