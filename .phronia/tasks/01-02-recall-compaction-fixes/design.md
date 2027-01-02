# Design：recall 注入自反馈与预算压缩失配修复

## 1. 数据契约

- `packages/core/src/protocol.ts`：`CanonicalEvent` 增加可选 `injected?: boolean`。
- `packages/adapter-dsh/src/dsh-log-port.ts`：
  - `eventAt` 读取 DSH event 的 message source：当 `isCompactCheckpointSource(source)` 为真（可进一步判断 `compactionId === 'core-attention-recall'` 或 source 中含 compact-checkpoint） → `injected: true`。
  - 保持 `kind` 仍为 `user/message`、`text` 不变，避免破坏现有依赖。
- 新增 `isRecallBlockText(text)`（建议放 `packages/core/src/recall-block.ts` 并导出）：匹配 `[RECALLED CONTEXT — auto-injected` 前缀；adapter 与 runtime 复用。

## 2. 反自反馈

- `AttentionOrchestrator._latestUserQuery`：跳过 `event.injected === true`（并可选跳过 `isRecallBlockText(event.text)` 双保险）。
- `LogIndex`（`packages/runtime/src/log-index.ts`）：索引时跳过 `injected` 事件与 recall 块文本，避免它们成为召回文档。
- `_injectRecallBlock`：
  - 先取 `surfaceSeqs = new Set(host.classifySurface().map(n => n.seq))`；
  - `hits = await logIndex.searchAsync(...)` 后过滤 `hits.filter(h => !surfaceSeqs.has(h.doc.seq))`，取前 `injectTopK`；
  - 过滤后为空 → 不渲染、不注入、不更新 signature；
  - 若 `prev.userSeq === latest.seq && prev.transitionCount === transitionCount` → 跳过（现有逻辑保留）。

## 3. 渲染上限

- `renderRecallBlock`：
  - 对每个 hit（含第一个）计算 `estimateTokens(line)`；超 `maxTokens` 时截断 `doc.text` 到估算预算内并加 `…[truncated]`；
  - 保证返回块估算 ≤ `maxBlockTokens + 框架开销`；空内容返回 `''`；
  - 结构：`[RECALLED CONTEXT — ...]` + TRUST_RULE + `frameUntrusted` + hash 行 + `[end recalled context]` 不变。

## 4. Surface 分类

- `classifyDshSurface`（`packages/adapter-dsh/src/dsh-port.ts`）：
  - compact-checkpoint 消息先检查 `isRecallBlockText(text)`：是 → `{ kind:'work', tier:null, type:'recall', hasProtectedReasoning }`；否则维持 `kind:'tier', tier: tierOfText(text) ?? 'LIGHT'`。
  - `isOffloadText` 判定仍在前。
- 结果：recall 块进入 work 预算，`planDemote` 可将其随旧 work 段降级；不再因 `light:0` 被跳过。

## 5. 超预算兜底

- `packages/core/src/pyramid.ts` 新增：
  ```ts
  export function planOverBudgetDemote(nodes, plan, before, after): Transition | null
  ```
  逻辑：选最早 work 节点起、满足 `before/after` 平衡、累计 ≥ `minViableShadowTokens` 的 span（无需 work 超 budget，因为目标就是总预算 cap）→ `demote` 到 `plan.light > 0 ? 'LIGHT' : 'MID'`。
- `orchestrator.handlePressure`：在 `shouldCompact` allowed 后：
  1. `planNextTransition(...)`；
  2. 若 null 且 `accounted > cap` → `planOverBudgetDemote(...)`；
  3. 若仍 null → 维持 `decline/no-transition`（并带 diagnostic detail：work/tier 组成）。
- 不改变 `shouldCompact` 的 `emergency`（`stopLineTokens`）逻辑。
- `settings.ts` 解析后若 `0 < guards.stopLineTokens < windowCap(plan)` 追加一条 warning 文案（info/warn）；不改行为。

## 6. 测试计划

- `packages/core/tests/recall-block.test.mjs`：top hit 超限被截断；整体 ≤ 上限；空命中行为。
- `packages/core/tests/core.test.mjs`：`planOverBudgetDemote`（有 work/无 work/不平衡边界）。
- `packages/runtime/tests/runtime.test.mjs`：
  - log 内含 injected 事件时 `_latestUserQuery` 跳过，不重复触发 recall；
  - `injectRecallBlock` 往 log 追加 user/message 后下一步不会再以它为 query（模拟 DSH 行为）；
  - surface 内命中被过滤；过滤后无注入；
  - 单块注入大小受限。
- `packages/adapter-dsh/tests/session-surface.test.mjs`：recall 块分类为 work/recall；`DshSessionLogPort.eventAt` 标记 injected。
- 保持/补充 conformance 预算收敛用例。

## 7. 风险与回滚

- 分类改动（步骤 4）可能影响依赖 `tierCounts.LIGHT` 的统计/展示：`window_status` 的 work 计数会上升，这是预期修正；若发现问题可单独回退该字段逻辑。
- 兜底 demote 增加压缩频率：仅 `accounted > cap` 且无常规 transition 时触发，风险可控；可独立提交/回滚。
- `LogIndex` 跳过 injected 不会影响用户可见的 `search_history`（用户消息/工具结果仍索引），注入块不再污染召回。
