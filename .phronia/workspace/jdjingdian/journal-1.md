# Journal - jdjingdian (Part 1)

> AI development session journal
> Started: 2026-12-31

---



## Session 1: DSH 设置中心、运行态浮窗与调试日志
<!-- phronia-session: v=2 fp=8634214a55c6a6f1 -->

**Date**: 2026-12-31
**Task**: DSH 设置中心、运行态浮窗与调试日志
**Branch**: `main`

### Summary

Implemented the DSH settings page (three tabs, simple/advanced modes), runtime composer dock status pill, host APIs, debug JSONL logging, hot-reloadable settings, and four budget presets; verified with pnpm check, client typecheck/build, and pack verification.

### Git Commits

| Hash | Message |
|------|---------|
| `1546d4d` | feat(core,runtime,hybrid): add preset profiles, debug log, and hot-reloadable settings |
| `32d50d4` | feat(dsh): add settings page, runtime status pill, and host APIs |
| `d9e9878` | docs(task): complete dsh settings center planning artifacts |

### Status

[OK] **Completed**


## Session 2: DSH 设置页与运行态胶囊 UI 修复及石墨灰/蓝 Work 配色
<!-- phronia-session: v=2 fp=163618cb8e471900 -->

**Date**: 2027-01-01
**Task**: DSH 设置页与运行态胶囊 UI 修复及石墨灰/蓝 Work 配色
**Branch**: `main`

### Summary

修复保存按钮黑底黑字（CSS 重置特异性）、收紧胶囊与浮层字号、重做 Core/HEAVY/MID/LIGHT/Work 分层配色并统一 --ca-tier-* 变量，补充样式回归测试与亮/暗截图验证。

### Main Changes

- styles.ts 表单重置改用 :where() 零特异性，恢复主按钮/链接/浮层控件颜色；开关滑块居中；补齐 --ca-success-text
- 胶囊改为 24px/11.5px，浮层收紧至 340px 与 11-14px 字号档位，缓存请求数移至标签行
- 分层色统一为 --ca-tier-*：墨色 Core、石墨灰 HEAVY/MID/LIGHT、亮蓝 Work，亮/暗双主题

### Git Commits

| Hash | Message |
|------|---------|
| `8a5fba8` | fix(dsh): restore button colors and refine settings/pill UI |

### Testing

- [OK] pnpm build && pnpm test（全仓；adapter-dsh 61 tests 通过）
- [OK] typecheck:client 通过；实样式壳亮/暗与 390px 截图检查无溢出

### Status

[OK] **Completed**


## Session 3: 修复 Node 20 下 node --test 引号 glob 导致的 CI 测试发现失败
<!-- phronia-session: v=2 fp=ef750d0673baba60 -->

**Date**: 2027-01-01
**Task**: 修复 Node 20 下 node --test 引号 glob 导致的 CI 测试发现失败
**Branch**: `main`

### Summary

将 6 个 workspace 包的 test 脚本从 node --test "tests/*.test.mjs" 改为裸 node --test，使用 Node 内建测试发现规则，兼容 Node 20/22/24；用 Node 20 实测全部通过。

### Main Changes

- core/runtime/adapter-dsh/cli/retriever-hybrid/conformance 的 package.json test 脚本统一改为 node --test

### Git Commits

| Hash | Message |
|------|---------|
| `5950678` | fix(ci): use node --test auto-discovery for Node 20 compatibility |

### Testing

- [OK] 当前 Node 与 Node 20 下 6 个包测试全部通过（core 110、runtime 37、cli 7、hybrid 11、conformance 5、adapter-dsh 61）
- [OK] pnpm check（integrate 验证）通过

### Status

[OK] **Completed**


## Session 4: Recall 注入自反馈修复与任务计划感知语义压缩
<!-- phronia-session: v=2 fp=69d80fcce449d2a5 -->

**Date**: 2027-01-02
**Task**: Recall 注入自反馈修复与任务计划感知语义压缩
**Branch**: `main`

### Summary

修复 Channel-1 recall 自反馈循环与 LIGHT 死重，新增任务计划分段感知的语义压缩（方案 A，oldest-first，整章优先），并通过 DSH 0.4 全量基准（含 dsh-live-compact 1.4.4 与 ultra_clean）验证。

### Main Changes

- recall injected 标记/查询过滤/LogIndex 排除/surface 命中过滤/top-hit 上限；recall 块归 work/recall；planOverBudgetDemote 兜底
- update_task_plan 工具 + PlanStore + 协议提示词 + planSemanticTransition + 语义摘要锚点
- benchmarks: DSH 0.4 日志解析与 recall 自反馈不变量检测（benchmarks 仓库 bd3af51）

### Git Commits

| Hash | Message |
|------|---------|
| `873c334` | fix(compaction): fix recall injection loop and add task-plan-aware semantic compaction |
| `18a4c13` | chore(task): record planning artifacts for dynamic-section-compaction |

### Testing

- [OK] pnpm check: core 130 / runtime 53 / cli 7 / retriever-hybrid 11 / conformance 7 / dsh 67，275 tests 全绿
- [OK] benchmarks selftests + 23 unittest；smoke_clean/ultra_clean/pilot24 live 全通过（B/D 均 12/12、21/21）

### Status

[OK] **Completed**

### Next Steps

- 修复 tryLocalFold cap/budget 失配导致的 2 次 LLM fallback；评估窗口感知 preset 自动选择
