# 实施计划（父任务：集成与验收）

## 前置门禁

- [ ] 用户确认 HTML 效果图（`.phronia/tasks/12-31-dsh-settings-ui/prototype/index.html`，设置页/浮窗）与 4 档预设数值（tight 45K / fusion 90K / long 172K / ultra 245K；auto 暂缓）。
- [ ] 各子任务 `design.md` / `implement.md` 评审通过后再 `task.py start`（当前全部保持 `planning`）。

## 已确认设计决策

- 设置承载：`plugins.row.config` 行配置页（key `@core-attention/dsh#core-attention-compaction`），使用 DSH 传入的 `form`。
- 配置生效：尽量热重载（`orchestrator.reconfigure`）；无法热应用的字段必须提示需完整重载插件。
- 更新：默认开启每日低频后台检查；发现更新后手动点击跳转 DSH 插件页并确认更新，不自动下载/替换。
- Debug：开关打开后展开 debug 设置面板；默认 `summary` 只记元数据，`verbose` 详细模式，`includeContent` 默认关闭。
- 预设：`tight`/`fusion`/`long`/`ultra` 完整窗口 profile + 独立 `observeOnly` 模式；`auto` 暂缓；修复 patch 显式字段覆盖预设的问题。

## 推荐实施顺序

1. **子任务 1：`12-31-dsh-settings-backend`**
   - `core/settings.ts`：预设 4 档完整 profile、`observeOnly` 拆分与旧 `observe` 兼容、`debug`/`update`/`ui` 解析（`update.autoCheck` 默认 true）、env 覆盖；
   - `runtime`：`DebugLog`（复用 `JsonlStore`）与脱敏；orchestrator 接 debug 事件、session freeze/override、**`reconfigure(settings)` 热更新**与资源重建；
   - `adapter-dsh`：config schema（description、volatile 兼容）、`cordis.patch.yml` 清理显式 window/observeOnly、engine 会话追踪/配置更新监听（`loader/volatile-update` → reconfigure + requiresReload 列表）、Host 路由（status/session-status/session-control/embedding-test/update-check/storage-stats/debug-tail/debug-clear）与每日低频更新检查。
   - 验证：`pnpm --filter @core-attention/core build && pnpm --filter @core-attention/core test`；`pnpm --filter @core-attention/runtime build && pnpm --filter @core-attention/runtime test`；`pnpm --filter @core-attention/dsh build && pnpm --filter @core-attention/dsh test`。
2. **子任务 2：`12-31-dsh-settings-ui`**（依赖 1 的字段与路由契约）
   - 新增 client 构建链与 `dsh.client` 声明；
   - 行配置页（`plugins.row.config`）与分组控件、预设卡片、debug 开关展开面板、Embedding 测试/更新/调试/存储 UI、i18n、保存与热重载提示；
   - 视觉自查 + 独立评审修订。
   - 验证：`pnpm --filter @core-attention/dsh build`（含 client bundle）；`pnpm check`；在 DSH Web/Desktop 冒烟加载设置页并保存/刷新读回、热更新验证。
3. **子任务 3：`12-31-dsh-runtime-pill`**（依赖 1 的状态/控制路由；可与 2 并行开发，集成顺序在 2 之后）
   - composer dock 胶囊 + portal popover + 状态刷新 + Freeze/临时预设 + 设置入口；
   - 验证：数值与 `window_status`/`session-status` 一致；Freeze 后压缩被抑制并可恢复；窄屏/键盘/Esc 检查。
4. **父任务集成**
   - 全仓 `pnpm check`；`pnpm pack:verify`（如发布前需要）；
   - DSH Web 端到端走查：行配置页保存 → 热更新生效（不等重载）→ 刷新读回 → 测试连接 → 检查更新（每日检查缓存/手动）→ debug 开关展开面板并产生 JSONL → 清空 → 胶囊显示 → Freeze → 恢复 → 临时预设；
   - 检查 `@core-attention/core`、`@core-attention/runtime` 依赖仍无 React/DOM；
   - 所有子任务验收清单逐项勾选，归档前运行 oil-ui-pro 独立评审的复核。

## 验证命令汇总

```bash
pnpm check
pnpm --filter @core-attention/dsh build
pnpm --filter @core-attention/dsh test
# 客户端构建/类型检查（实现后新增）
pnpm --filter @core-attention/dsh typecheck:client
# 打包校验
pnpm pack:verify
```

## 评审门禁

- 方案评审：用户确认本规划（含 oil-ui-pro 六行/方案卡）后才进入实现。
- 实现评审：每个子任务完成自测后由 `phronia-check`/人工检查验收项；UI 子任务按 `oil-ui-pro` 派独立视觉评审（工作区领域补充）与轻量 UX 走查。
- 集成评审：父任务验收清单 + 真实 DSH 冒烟通过后才可归档。

## 回滚点

- 后端：配置字段与路由均为增量；`debug.enabled` 默认 false；出现问题时关闭 debug/移除路由注册即可回退。
- 客户端：`dsh.client` 与 `ui.showStatusPill` 默认不影响 host-only 路径；移除 `dsh.client` 声明或设置 `ui.showStatusPill=false` 可回退到无 UI 状态。
- 每次子任务独立提交/变更集，集成失败可按子任务回滚。
